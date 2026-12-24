/**
 * The --find-in-page suite's page preload: the app's find API (src/find-page-api.ts) as `window.findFixture`, which
 * the workbench fixture hands the app as `window.electronAPI.find`. The suite's main runs the app's src/find-bar.ts.
 */
import { contextBridge, ipcRenderer } from 'electron';
import { findPageApi } from '../../src/find-page-api';

contextBridge.exposeInMainWorld('findFixture', findPageApi(ipcRenderer));
