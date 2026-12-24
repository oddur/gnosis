/**
 * The find bar's preload (src/find-bar.ts): `window.gnosisFindBar` and nothing else. None of the main window's API.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { FindBarApi, FindBarState, FindCommand } from '../lib/find-in-page';

const api: FindBarApi = {
  platform: process.platform,
  command: (command: FindCommand) => ipcRenderer.send('find-bar:command', command),
  resize: (height: number) => ipcRenderer.send('find-bar:resize', height),
  onState: (callback: (state: FindBarState) => void) => {
    const listener = (_event: IpcRendererEvent, state: FindBarState) => callback(state);
    ipcRenderer.on('find-bar:state', listener);
    return () => {
      ipcRenderer.removeListener('find-bar:state', listener);
    };
  },
  onOpen: (callback: (dark: boolean) => void) => {
    const listener = (_event: IpcRendererEvent, dark: unknown) => callback(dark === true);
    ipcRenderer.on('find-bar:open', listener);
    return () => {
      ipcRenderer.removeListener('find-bar:open', listener);
    };
  },
  onReset: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('find-bar:reset', listener);
    return () => {
      ipcRenderer.removeListener('find-bar:reset', listener);
    };
  },
};
contextBridge.exposeInMainWorld('gnosisFindBar', api);
