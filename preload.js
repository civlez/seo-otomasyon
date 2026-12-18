'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const INVOKE = new Set(['app:version', 'settings:get', 'settings:set', 'google:connect', 'google:disconnect', 'brand:list', 'brand:get', 'brand:save', 'brand:delete', 'brand:test', 'brand:wp-connect',
  'sitemap:list', 'sitemap:add', 'sitemap:remove', 'sitemap:refresh', 'run:start', 'run:cancel', 'job:list', 'job:approve', 'job:conflict', 'job:discard', 'logs:list', 'open:external']);
const ON = new Set(['job', 'log', 'run-done']);
contextBridge.exposeInMainWorld('api', {
  invoke: async (ch, arg) => {
    if (!INVOKE.has(ch)) throw new Error('İzin verilmeyen kanal: ' + ch);
    const r = await ipcRenderer.invoke(ch, arg);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  on: (ch, cb) => { if (ON.has(ch)) ipcRenderer.on(ch, (_e, p) => cb(p)); },
});
