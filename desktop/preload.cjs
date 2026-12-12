// Pont minimal entre l'interface (www/) et Windows : rien d'autre n'est exposé à la page.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('agendaDesktop', {
  info: () => ipcRenderer.invoke('agenda:info'),
  notify: o => ipcRenderer.send('agenda:notify', { title: String(o.title || ''), body: String(o.body || ''), date: String(o.date || '') }),
  remind: o => ipcRenderer.send('agenda:remind', { title: String(o.title || ''), body: String(o.body || ''), date: String(o.date || ''), key: String(o.key || ''), id: String(o.id || ''), kind: String(o.kind || ''), test: !!o.test }),
  closeReminder: key => ipcRenderer.send('agenda:remind-close', String(key || '')),
  setBoot: on => ipcRenderer.invoke('agenda:boot', !!on),
  checkUpdates: () => ipcRenderer.send('agenda:update'),
  onOpen: fn => { ipcRenderer.on('agenda:open', (_e, d) => fn(d)); },
  onAction: fn => { ipcRenderer.on('agenda:action', (_e, a) => fn(a)); }
});
