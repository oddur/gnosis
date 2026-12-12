import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { IPty } from 'node-pty';

/**
 * The worktree terminal's PTY host (docs/terminal.md): an Electron utility process that runs node-pty, as VS Code's pty
 * host does, so a native crash ends this process and not the main one. Main is its only peer and decides everything:
 * which shell, which folder, which environment. This process only starts, feeds, resizes and stops PTYs.
 *
 * node-pty is loaded at run time, not bundled: it is a native module, shipped unpacked beside app.asar
 * (forge.config.ts). Tests name the module's folder in the first message instead.
 */
export type HostRequest =
  | { type: 'init'; ptyModule?: string }
  | {
      type: 'spawn';
      id: string;
      file: string;
      args: string[];
      cwd: string;
      env: Record<string, string>;
      cols: number;
      rows: number;
    }
  | { type: 'write'; id: string; data: string }
  | { type: 'resize'; id: string; cols: number; rows: number }
  | { type: 'kill'; id: string };

export type HostEvent =
  | { type: 'spawned'; id: string; pid: number }
  | { type: 'data'; id: string; data: string }
  | { type: 'exit'; id: string; exitCode: number | null }
  | { type: 'error'; id: string; message: string };

type NodePty = typeof import('node-pty');

const port = process.parentPort;
const ptys = new Map<string, IPty>();
const load = createRequire(__filename);
let ptyModule = 'node-pty';
let pty: NodePty | undefined;
const post = (event: HostEvent) => port.postMessage(event);

/**
 * npm's tarball drops the execute bit of node-pty's macOS spawn-helper, and every spawn then fails ("posix_spawnp
 * failed"). The packaged app's copy is fixed when it is built (lib/node-pty-packaging.ts); a development checkout's is
 * fixed here, once. Inside app.asar there is nothing to fix: the helper is beside it, in app.asar.unpacked.
 */
function repairSpawnHelper() {
  if (process.platform !== 'darwin') return;
  try {
    const root = path.dirname(load.resolve(`${ptyModule}/package.json`)).replace('app.asar', 'app.asar.unpacked');
    for (const dir of ['build/Release', `prebuilds/${process.platform}-${process.arch}`]) {
      const helper = path.join(root, dir, 'spawn-helper');
      if (!fs.existsSync(helper)) continue;
      try {
        fs.accessSync(helper, fs.constants.X_OK);
      } catch {
        fs.chmodSync(helper, 0o755);
      }
    }
  } catch {
    // The spawn reports what is wrong.
  }
}

function spawn(request: Extract<HostRequest, { type: 'spawn' }>) {
  try {
    if (!pty) {
      repairSpawnHelper();
      pty = load(ptyModule) as NodePty;
    }
    const term = pty.spawn(request.file, request.args, {
      name: 'xterm-256color',
      cwd: request.cwd,
      env: request.env,
      cols: request.cols,
      rows: request.rows,
      encoding: 'utf8',
      // ConPTY from node-pty's own conpty.dll and OpenConsole.exe. Its kill() then needs no helper process: the other
      // path forks one with Node, which the packaged app cannot run (the RunAsNode fuse is off).
      ...(process.platform === 'win32' ? { useConpty: true, useConptyDll: true } : {}),
    });
    ptys.set(request.id, term);
    post({ type: 'spawned', id: request.id, pid: term.pid });
    term.onData((data) => post({ type: 'data', id: request.id, data }));
    term.onExit(({ exitCode }) => {
      ptys.delete(request.id);
      post({ type: 'exit', id: request.id, exitCode: Number.isInteger(exitCode) ? exitCode : null });
    });
  } catch (error) {
    post({ type: 'error', id: request.id, message: error instanceof Error ? error.message : String(error) });
    post({ type: 'exit', id: request.id, exitCode: null });
  }
}

port.on('message', ({ data }: { data: HostRequest }) => {
  switch (data.type) {
    case 'init':
      if (data.ptyModule) ptyModule = data.ptyModule;
      break;
    case 'spawn':
      spawn(data);
      break;
    case 'write':
      ptys.get(data.id)?.write(data.data);
      break;
    case 'resize':
      try {
        ptys.get(data.id)?.resize(data.cols, data.rows);
      } catch {
        // Exited between the message and the resize.
      }
      break;
    case 'kill':
      try {
        ptys.get(data.id)?.kill(process.platform === 'win32' ? undefined : 'SIGHUP');
      } catch {
        // Already gone.
      }
      break;
  }
});
