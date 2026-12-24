/**
 * The page's side of find on this screen (src/find-bar.ts): `window.electronAPI.find`. Shared by the main window's
 * preload and the browser suite's fixture preload, so both speak the same channels.
 */
import type { IpcRenderer, IpcRendererEvent } from 'electron';
import type { FindBarState, FindCommand, FindKeyAction, FindPageApi, FindResult, FindSearchOptions } from '../lib/find-in-page';

export function findPageApi(ipc: IpcRenderer): FindPageApi {
  const on =
    <T>(channel: string) =>
    (callback: (value: T) => void) => {
      const listener = (_event: IpcRendererEvent, value: T) => callback(value);
      ipc.on(channel, listener);
      return () => {
        // Return nothing: removeListener returns ipcRenderer itself, which must not cross the context bridge.
        ipc.removeListener(channel, listener);
      };
    };
  return {
    open: (dark: boolean) => ipc.send('find:open', dark),
    search: (text: string, options: FindSearchOptions) => ipc.invoke('find:search', text, options) as Promise<number>,
    stop: () => ipc.send('find:stop'),
    state: (state: FindBarState) => ipc.send('find:state', state),
    onCommand: on<FindCommand>('find:command'),
    onResult: on<FindResult>('find:result'),
    onKey: on<FindKeyAction>('find:key'),
  };
}
