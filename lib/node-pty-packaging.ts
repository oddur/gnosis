import fs from 'node:fs';
import path from 'node:path';

/**
 * Packaging for node-pty, Gnosis's only native runtime module (docs/terminal.md, forge.config.ts). The Vite plugin
 * ships only `.vite/`, so node-pty is copied into the app here, with only what this platform runs:
 *
 * - macOS and Windows: node-pty's own N-API prebuilds for this platform and architecture (`pty.node` and
 *   `spawn-helper` on macOS; `conpty.node`, `conpty.dll` and `OpenConsole.exe` on Windows). N-API binaries load in any
 *   Electron, so they need no rebuild; Forge's rebuild skips them because no `binding.gyp` is copied.
 * - Linux: no prebuilds exist, so the sources are copied and Forge's rebuild step (after this hook) compiles them
 *   against this Electron's headers. `finishNodePty` then keeps only the built `pty.node`.
 *
 * forge.config.ts unpacks the whole module from app.asar: a native module and an executable cannot load from inside it.
 */
export function copyNodePty(projectDir: string, buildPath: string, platform: string, arch: string) {
  const source = path.join(projectDir, 'node_modules', 'node-pty');
  const target = path.join(buildPath, 'node_modules', 'node-pty');
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  for (const file of ['package.json', 'LICENSE']) fs.copyFileSync(path.join(source, file), path.join(target, file));
  // The JavaScript, without its tests and source maps.
  fs.cpSync(path.join(source, 'lib'), path.join(target, 'lib'), {
    recursive: true,
    filter: (file) => !/\.(test\.js|map)$/.test(file),
  });
  if (platform === 'linux') {
    fs.copyFileSync(path.join(source, 'binding.gyp'), path.join(target, 'binding.gyp'));
    fs.cpSync(path.join(source, 'src', 'unix'), path.join(target, 'src', 'unix'), { recursive: true });
    // binding.gyp reads node-addon-api's headers. Build time only: finishNodePty removes it.
    fs.cpSync(
      path.join(projectDir, 'node_modules', 'node-addon-api'),
      path.join(buildPath, 'node_modules', 'node-addon-api'),
      {
        recursive: true,
      }
    );
    return;
  }
  const prebuilt = path.join(source, 'prebuilds', `${platform}-${arch}`);
  if (!fs.existsSync(prebuilt)) throw new Error(`node-pty has no prebuilt binary for ${platform}-${arch}.`);
  fs.cpSync(prebuilt, path.join(target, 'prebuilds', `${platform}-${arch}`), {
    recursive: true,
    // Debug symbols stay out of the app.
    filter: (file) => !file.endsWith('.pdb'),
  });
  // npm's tarball drops spawn-helper's execute bit; without it every spawn fails with "posix_spawnp failed".
  const helper = path.join(target, 'prebuilds', `${platform}-${arch}`, 'spawn-helper');
  if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
}

/** After Forge's rebuild: what node-pty needs at run time, and nothing it was built from. Throws when it did not build. */
export function finishNodePty(buildPath: string, platform: string, arch: string) {
  const target = path.join(buildPath, 'node_modules', 'node-pty');
  const required =
    platform === 'linux'
      ? ['build/Release/pty.node']
      : platform === 'darwin'
        ? [`prebuilds/${platform}-${arch}/pty.node`, `prebuilds/${platform}-${arch}/spawn-helper`]
        : [
            `prebuilds/${platform}-${arch}/conpty.node`,
            `prebuilds/${platform}-${arch}/conpty/conpty.dll`,
            `prebuilds/${platform}-${arch}/conpty/OpenConsole.exe`,
          ];
  const missing = required.filter((file) => !fs.existsSync(path.join(target, file)));
  if (missing.length) throw new Error(`node-pty is incomplete in the packaged app: ${missing.join(', ')} missing.`);
  if (platform !== 'linux') return;
  const built = path.join(target, 'build', 'Release', 'pty.node');
  const kept = fs.readFileSync(built);
  for (const entry of ['build', 'src', 'binding.gyp'])
    fs.rmSync(path.join(target, entry), { recursive: true, force: true });
  fs.mkdirSync(path.dirname(built), { recursive: true });
  fs.writeFileSync(built, kept, { mode: 0o755 });
  fs.rmSync(path.join(buildPath, 'node_modules', 'node-addon-api'), { recursive: true, force: true });
}
