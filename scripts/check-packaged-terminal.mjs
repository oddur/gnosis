// The packaged app's terminal check (docs/terminal.md): node-pty is Gnosis's only native module, so a packaging
// mistake (not unpacked from app.asar, not built for this Electron, not signed) shows only in the built app. Runs after
// `npm run make` (the `postmake` script), so CI's Package job checks every OS. It starts the packaged app with
// GNOSIS_TERMINAL_SMOKE set: the app opens a PTY in a temporary folder, runs `echo` and `pwd`, writes what it read and
// exits before any window opens (src/terminal-smoke.ts). A fresh --user-data-dir keeps it away from saved data.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import console from 'node:console';
import { setTimeout, clearTimeout } from 'node:timers';

const platform = process.env.npm_config_platform || process.platform;
const arch = process.env.npm_config_arch || process.arch;
const out = path.resolve('out');
const folder = fs.existsSync(out) ? fs.readdirSync(out).find((name) => name.endsWith(`-${platform}-${arch}`)) : undefined;
if (!folder) {
  console.error(`[terminal check] No packaged app for ${platform}-${arch} in ${out}.`);
  process.exit(1);
}
const root = path.join(out, folder);
const app = platform === 'darwin' ? fs.readdirSync(root).find((name) => name.endsWith('.app')) : undefined;
const executable =
  platform === 'darwin'
    ? path.join(root, app ?? 'Gnosis.app', 'Contents', 'MacOS', 'gnosis')
    : path.join(root, platform === 'win32' ? 'gnosis.exe' : 'gnosis');
if (!fs.existsSync(executable)) {
  console.error(`[terminal check] Missing ${executable}.`);
  process.exit(1);
}

// A signed macOS build: node-pty's binaries must carry the app's signature, or notarization and Gatekeeper refuse them.
if (platform === 'darwin') {
  const bundle = path.join(root, app ?? 'Gnosis.app');
  const details = spawnSync('codesign', ['-dv', bundle], { encoding: 'utf8' });
  const signed = /TeamIdentifier=(?!not set)/.test(`${details.stdout}${details.stderr}`);
  const unpacked = path.join(bundle, 'Contents', 'Resources', 'app.asar.unpacked', 'node_modules', 'node-pty');
  const binaries = fs
    .readdirSync(unpacked, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.node') || path.basename(file) === 'spawn-helper')
    .map((file) => path.join(unpacked, file));
  if (!binaries.length) {
    console.error('[terminal check] node-pty has no binaries in app.asar.unpacked.');
    process.exit(1);
  }
  if (signed)
    for (const binary of binaries) {
      const verify = spawnSync('codesign', ['--verify', '--strict', '--verbose=2', binary], { encoding: 'utf8' });
      if (verify.status !== 0) {
        console.error(`[terminal check] ${binary} is not signed: ${verify.stderr}`);
        process.exit(1);
      }
    }
  else console.log('[terminal check] Unsigned build: signatures not checked.');
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-terminal-check-'));
const result = path.join(work, 'result.json');
const args = [`--user-data-dir=${path.join(work, 'profile')}`];
let file = executable;
const env = { ...process.env, GNOSIS_TERMINAL_SMOKE: result };
delete env.ELECTRON_RUN_AS_NODE;
// A fresh build has no keychain access: Chromium's cookie encryption uses a stand-in keychain instead of asking.
if (platform === 'darwin') args.push('--use-mock-keychain');
if (platform === 'linux') {
  // The packaged app's chrome-sandbox is not set up on a build machine; the PTY check does not need it.
  args.push('--no-sandbox');
  if (!process.env.DISPLAY && spawnSync('which', ['xvfb-run']).status === 0) {
    args.unshift('-a', executable);
    file = 'xvfb-run';
  } else if (!process.env.DISPLAY) args.push('--ozone-platform=headless');
}
console.log(`[terminal check] ${file} ${args.join(' ')}`);
const code = await new Promise((resolve) => {
  const child = spawn(file, args, { env, stdio: 'inherit' });
  // Catches a hang only: the app reports its own outcome well before this.
  const timer = setTimeout(() => {
    console.error('[terminal check] The app did not exit within 120 s.');
    child.kill('SIGKILL');
  }, 120_000);
  child.on('error', (error) => {
    clearTimeout(timer);
    console.error(error);
    resolve(1);
  });
  child.on('exit', (exitCode) => {
    clearTimeout(timer);
    resolve(exitCode ?? 1);
  });
});
const report = fs.existsSync(result) ? fs.readFileSync(result, 'utf8') : '';
fs.rmSync(work, { recursive: true, force: true });
console.log(`[terminal check] App exited with ${code}. ${report || 'It wrote no result.'}`);
if (code !== 0 || !report || !JSON.parse(report).ok) {
  console.error('[terminal check] The packaged app could not run a shell in a PTY.');
  process.exit(1);
}
console.log('[terminal check] The packaged app ran a shell in a PTY and read its output.');
