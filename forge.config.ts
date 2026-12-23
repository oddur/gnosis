import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDMG } from '@electron-forge/maker-dmg';
import { MakerDeb } from '@electron-forge/maker-deb';
import { MakerRpm } from '@electron-forge/maker-rpm';
import { PublisherGithub } from '@electron-forge/publisher-github';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'path';
import fs from 'fs';
import { publishAsPrerelease } from './lib/release-guard';
import { copyNodePty, finishNodePty } from './lib/node-pty-packaging';

// The Release workflow writes the tag's version into package.json before it publishes (docs/releasing.md).
const version = (JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as { version: string })
  .version;

const windowsIcon = path.resolve(__dirname, 'icon/windows/Gnosis.ico');
const linuxIcon = path.resolve(__dirname, 'icon/linux/gnosis.png');
const classicIcon = path.resolve(__dirname, 'icon/macos/AppIcon.icns');

// Electron Packager compiles a .icon only on macOS 26 with Xcode 26+. Keep the ICNS in every Mac build.
function applicationIcon() {
  if (process.platform === 'win32') return windowsIcon;
  if (process.platform !== 'darwin') return linuxIcon;
  if (parseInt(os.release(), 10) < 25) return classicIcon;
  const version = spawnSync('actool', ['--version'], { encoding: 'utf8' }).stdout;
  const major = version?.match(/<key>short-bundle-version<\/key>\s*<string>(\d+)/)?.[1];
  return Number(major) >= 26 ? [classicIcon, path.resolve(__dirname, 'icon/macos/Gnosis.icon')] : classicIcon;
}

const config: ForgeConfig = {
  packagerConfig: {
    // node-pty (the worktree terminal, docs/terminal.md) is native: its .node files and macOS's spawn-helper cannot
    // load from inside app.asar, so the module is unpacked beside it. osxSign signs every Mach-O file in the bundle,
    // these included, with the hardened runtime, before notarization.
    asar: { unpack: '**/node_modules/node-pty/**' },
    executableName: 'gnosis',
    // Pinned to the value Forge used by default. macOS keys notification permission, Focus settings and saved
    // credentials by bundle id: changing it would reset them for every user.
    appBundleId: 'com.electron.gnosis',
    icon: applicationIcon(),
    extraResource: [
      path.resolve(__dirname, 'icon/tray'),
      ...(process.platform === 'linux' ? [linuxIcon] : []),
      path.resolve(__dirname, 'resources/mergiraf'),
      // Postgres's parser for the schema diff (src/pg-schema-worker.ts), read by path from Resources.
      path.resolve(__dirname, 'node_modules/libpg-query/wasm/libpg-query.wasm'),
    ],
    // macOS: CFBundleURLTypes for gnosis:// links (#309). Development builds use gnosis-dev:// and never register it here.
    protocols: [{ name: 'Gnosis', schemes: ['gnosis'] }],
    ...(process.env.APPLE_TEAM_ID
      ? {
          osxSign: {
            optionsForFile: () => ({
              entitlements: path.resolve(__dirname, 'entitlements.plist'),
              entitlementsInherit: path.resolve(__dirname, 'entitlements.child.plist'),
            }),
          },
          osxNotarize: {
            appleId: process.env.APPLE_ID ?? '',
            appleIdPassword: process.env.APPLE_ID_PASSWORD ?? '',
            teamId: process.env.APPLE_TEAM_ID,
          },
        }
      : {}),
  },
  // Only node-pty is native, and only Linux compiles it, for this Electron (lib/node-pty-packaging.ts): macOS and
  // Windows use its N-API prebuilds, so `npm start` there needs no compiler.
  rebuildConfig: { onlyModules: process.platform === 'linux' ? ['node-pty'] : [] },
  hooks: {
    // The Vite plugin ships only .vite/: node-pty is copied in, before Forge's rebuild step runs.
    packageAfterCopy: (_config, buildPath, _electronVersion, platform, arch) => {
      copyNodePty(__dirname, buildPath, platform, arch);
      return Promise.resolve();
    },
    packageAfterPrune: (_config, buildPath, _electronVersion, platform, arch) => {
      finishNodePty(buildPath, platform, arch);
      return Promise.resolve();
    },
  },
  makers: [
    new MakerSquirrel({
      authors: 'Oddur Magnusson',
      iconUrl: 'https://raw.githubusercontent.com/oddur/gnosis/main/icon/windows/Gnosis.ico',
      setupIcon: windowsIcon,
    }),
    new MakerZIP({}, ['darwin']),
    new MakerDMG({ name: 'Gnosis', icon: classicIcon }),
    new MakerDeb({ options: { icon: linuxIcon } }),
    new MakerRpm({ options: { license: 'MIT', icon: linuxIcon } }),
  ],
  publishers: [
    new PublisherGithub({
      repository: { owner: 'oddur', name: 'gnosis' },
      draft: false,
      // vX.Y.Z-beta.N publishes as a GitHub prerelease, which update.electronjs.org and GitHub's "latest" skip (#404).
      // Throws when the workflow's GNOSIS_RELEASE_KIND disagrees with the version, so a beta never publishes as stable.
      prerelease: publishAsPrerelease(version, process.env.GNOSIS_RELEASE_KIND),
    }),
  ],
  plugins: [
    new VitePlugin({
      build: [
        { entry: 'src/main.ts', config: 'vite.main.config.ts', target: 'main' },
        { entry: 'src/markdown-review-worker.ts', config: 'vite.markdown-worker.config.ts', target: 'main' },
        { entry: 'src/app-data-worker.ts', config: 'vite.main.config.ts', target: 'main' },
        // Conflict checks and Reduce noise's comparison with tree-sitter, off the main thread (src/conflict-checks.ts).
        { entry: 'src/conflict-check-worker.ts', config: 'vite.main.config.ts', target: 'main' },
        // Tree-sitter definitions for chat's PR-wide context (src/chat-context-definitions.ts).
        { entry: 'src/chat-context-worker.ts', config: 'vite.main.config.ts', target: 'main' },
        // The dependency graph's parsing and building, off the main thread (src/dependency-graph-service.ts).
        { entry: 'src/dependency-graph-worker.ts', config: 'vite.main.config.ts', target: 'main' },
        // The schema diff's Postgres reader (libpg-query), off the main thread (src/schema-diff-service.ts).
        { entry: 'src/pg-schema-worker.ts', config: 'vite.main.config.ts', target: 'main' },
        // The worktree terminal's PTY host, a utility process that loads node-pty (src/terminal-host.ts).
        { entry: 'src/terminal-host.ts', config: 'vite.main.config.ts', target: 'main' },
        { entry: 'src/preload.ts', config: 'vite.preload.config.ts', target: 'preload' },
        // The menu bar panel's own small preload (#308), none of the main window's API.
        { entry: 'src/menubar-preload.ts', config: 'vite.preload.config.ts', target: 'preload' },
        // The find bar's own small preload (src/find-bar.ts), none of the main window's API.
        { entry: 'src/find-bar-preload.ts', config: 'vite.preload.config.ts', target: 'preload' },
        // The exported explanation's reader (Export as HTML): a classic script and its stylesheet, next to main.js, which
        // src/explanation-export.ts inlines into each exported file. A web build, so it takes the preload target's
        // single-chunk output; vite.reader.config.ts makes it an IIFE.
        { entry: 'src/explanation-reader.tsx', config: 'vite.reader.config.ts', target: 'preload' },
      ],
      renderer: [
        { name: 'main_window', config: 'vite.renderer.config.ts' },
        // The menu bar panel (#308): menubar.html, src/menubar/main.tsx.
        { name: 'menubar_window', config: 'vite.menubar.config.ts' },
        // The find bar over each app window (src/find-bar.ts): find-bar.html, src/find-bar/main.tsx.
        { name: 'find_bar', config: 'vite.find-bar.config.ts' },
      ],
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
