// Fenêtre de rappel : seuls les boutons sont reliés à l'appli.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('rappel', { act: a => ipcRenderer.send('rappel:act', String(a)) });
