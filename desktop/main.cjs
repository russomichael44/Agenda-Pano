/* Agenda équipe – application Windows (Electron).
   La même interface que l'appli Android (dossier www/), servie depuis app://agenda pour que
   les données (localStorage, IndexedDB) restent au même endroit d'une version à l'autre.
   Fermer la fenêtre la cache seulement : l'agenda reste près de l'horloge pour les rappels. */
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, protocol, net, shell, nativeImage, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const APP_ID = 'com.agendaequipe.app';
const ORIGIN = 'app://agenda';
const WWW = path.join(__dirname, 'www');
const ICON = path.join(__dirname, 'icons', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const TRAY = path.join(__dirname, 'icons', process.platform === 'win32' ? 'icon.ico' : 'tray.png');
const START_HIDDEN = process.argv.includes('--hidden');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required'); // bip des rappels sans clic préalable
if (process.platform === 'win32') app.setAppUserModelId(APP_ID); // nécessaire aux notifications Windows

let win = null, tray = null, quitting = false;
const notifs = new Set(); // garde les notifications en vie pour que le clic fonctionne

/* ---------- réglages de l'appli Windows (taille de fenêtre, démarrage…) ---------- */
const SETTINGS = () => path.join(app.getPath('userData'), 'reglages-windows.json');
function readSettings() { try { return JSON.parse(fs.readFileSync(SETTINGS(), 'utf8')); } catch (e) { return {}; } }
function writeSettings(patch) { const s = { ...readSettings(), ...patch }; try { fs.writeFileSync(SETTINGS(), JSON.stringify(s)); } catch (e) { } return s; }

function setBoot(on) {
  if (!app.isPackaged) return false;
  app.setLoginItemSettings({ openAtLogin: !!on, args: ['--hidden'] });
  writeSettings({ boot: !!on });
  return !!on;
}
const bootOn = () => app.isPackaged && app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;

/* ---------- fenêtre ---------- */
function visibleBounds(b) {
  if (!b || !b.width) return null;
  const ok = screen.getAllDisplays().some(d => { const a = d.workArea; return b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 && b.y >= a.y - 20 && b.y < a.y + a.height - 80; });
  return ok ? b : null;
}
function createWindow() {
  const st = readSettings(), b = visibleBounds(st.bounds) || { width: 1200, height: 820 };
  win = new BrowserWindow({
    ...b, minWidth: 380, minHeight: 560, show: false, title: 'Agenda équipe', icon: ICON,
    backgroundColor: '#0b1f4b', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: true }
  });
  if (st.maximized) win.maximize();
  win.loadURL(ORIGIN + '/index.html');
  win.once('ready-to-show', () => { if (!START_HIDDEN) win.show(); });

  let saveT = null;
  const saveBounds = () => { clearTimeout(saveT); saveT = setTimeout(() => { if (!win || win.isDestroyed() || win.isMinimized()) return; writeSettings({ maximized: win.isMaximized(), bounds: win.isMaximized() ? readSettings().bounds : win.getBounds() }); }, 500); };
  win.on('resize', saveBounds); win.on('move', saveBounds);

  win.on('close', e => {
    if (quitting) return;
    e.preventDefault(); win.hide();
    if (!readSettings().trayHint) {
      writeSettings({ trayHint: true });
      notify({ title: "L'agenda reste ouvert", body: "Il continue près de l'horloge pour les rappels. Pour le quitter : clic droit sur son icône > Quitter." });
    }
  });

  // liens externes (mode d'emploi…) : navigateur par défaut
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN)) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); } });

  // clic droit : couper / copier / coller (pratique pour coller l'invitation) + correcteur
  win.webContents.on('context-menu', (_e, p) => {
    const items = [];
    for (const s of (p.dictionarySuggestions || []).slice(0, 5)) items.push({ label: s, click: () => win.webContents.replaceMisspelling(s) });
    if (items.length) items.push({ type: 'separator' });
    if (p.isEditable) items.push({ role: 'cut', label: 'Couper' }, { role: 'copy', label: 'Copier' }, { role: 'paste', label: 'Coller' }, { type: 'separator' }, { role: 'selectAll', label: 'Tout sélectionner' });
    else if (p.selectionText && p.selectionText.trim()) items.push({ role: 'copy', label: 'Copier' });
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
  win.on('focus', () => win.flashFrame(false));
}
function showWin() {
  if (!win || win.isDestroyed()) createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

/* ---------- notifications Windows ---------- */
function notify({ title, body, date }) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: String(title).slice(0, 120), body: String(body || '').slice(0, 300), icon: path.join(__dirname, 'icons', 'icon.png') });
  notifs.add(n);
  const done = () => notifs.delete(n);
  n.on('click', () => { done(); showWin(); if (date) win.webContents.send('agenda:open', date); });
  n.on('close', done); n.on('failed', done);
  n.show();
  if (notifs.size > 30) notifs.delete(notifs.values().next().value);
}

/* ---------- fenêtre de rappel : petit message en bas à droite de l'écran, toujours visible
   (au-dessus des autres fenêtres, même en plein écran), qui reste jusqu'à ce qu'on réponde.
   Elle ne dépend pas des réglages de notifications de Windows (« Ne pas déranger »…). ---------- */
const reminders = new Map(); // id de la page -> { win, key, id, date }
const POP_W = 380, POP_H = 178;
function placeReminders() {
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()), a = d.workArea;
  let i = 0;
  for (const r of reminders.values()) {
    if (r.win.isDestroyed()) continue;
    r.win.setBounds({ x: a.x + a.width - POP_W - 12, y: a.y + a.height - (POP_H + 6) * (i + 1) - 6, width: POP_W, height: POP_H });
    i++;
  }
}
function showReminder(o) {
  if (o.key) for (const r of reminders.values()) if (r.key === o.key && !r.win.isDestroyed()) return; // déjà affiché
  const w = new BrowserWindow({
    width: POP_W, height: POP_H, frame: false, transparent: true, resizable: false, movable: true, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, show: false, hasShadow: false, backgroundColor: '#00000000', title: 'Rappel',
    webPreferences: { preload: path.join(__dirname, 'rappel-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false }
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.setVisibleOnAllWorkspaces(true);
  const q = new URLSearchParams({ t: o.title || '', b: o.body || '', k: o.kind || '', test: o.test ? '1' : '0' });
  const wcId = w.webContents.id;
  reminders.set(wcId, { win: w, key: o.key || '', id: o.id || '', date: o.date || '' });
  w.on('closed', () => { reminders.delete(wcId); placeReminders(); });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', e => e.preventDefault());
  placeReminders();
  w.loadURL(ORIGIN + '/rappel.html?' + q.toString());
  w.once('ready-to-show', () => w.showInactive()); // ne vole pas le clavier à ce qu'on est en train de taper
  if (win && !win.isDestroyed() && !win.isFocused()) win.flashFrame(true);
}
function closeReminders(key) { for (const r of [...reminders.values()]) if (r.key === key && !r.win.isDestroyed()) r.win.close(); }
ipcMain.on('rappel:act', (e, action) => {
  const r = reminders.get(e.sender.id); if (!r) return;
  if (action === 'open') { showWin(); if (r.date) win.webContents.send('agenda:open', r.date); }
  else if (r.key && win && !win.isDestroyed()) win.webContents.send('agenda:action', { action, key: r.key, id: r.id });
  if (!r.win.isDestroyed()) r.win.close();
});
ipcMain.on('agenda:remind', (_e, o) => showReminder(o));
ipcMain.on('agenda:remind-close', (_e, key) => { if (key) closeReminders(key); });

/* ---------- mises à jour automatiques (depuis les Releases GitHub) ---------- */
let updater = null, manualCheck = false;
function setupUpdates() {
  if (!app.isPackaged) return;
  try { updater = require('electron-updater').autoUpdater; } catch (e) { return; }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('update-downloaded', info => {
    const n = new Notification({ title: 'Mise à jour prête', body: 'Agenda équipe ' + info.version + ' est prêt. Clique ici pour redémarrer l\'agenda maintenant (sinon, elle s\'installera à la prochaine fermeture).', icon: path.join(__dirname, 'icons', 'icon.png') });
    notifs.add(n);
    n.on('click', () => { quitting = true; updater.quitAndInstall(true, true); });
    n.show();
  });
  updater.on('update-not-available', () => { if (manualCheck) notify({ title: 'Agenda équipe', body: "L'agenda est à jour (version " + app.getVersion() + ').' }); manualCheck = false; });
  updater.on('error', () => { if (manualCheck) notify({ title: 'Agenda équipe', body: 'Impossible de vérifier les mises à jour (connexion internet ?).' }); manualCheck = false; });
  const check = () => updater.checkForUpdates().catch(() => { });
  setTimeout(check, 15000);
  setInterval(check, 6 * 3600 * 1000);
}
function checkUpdatesNow() {
  if (!updater) { notify({ title: 'Agenda équipe', body: 'Version ' + app.getVersion() + '.' }); return; }
  manualCheck = true; updater.checkForUpdates().catch(() => { });
}

/* ---------- zone de notification (près de l'horloge) ---------- */
function createTray() {
  let img = nativeImage.createFromPath(TRAY);
  if (process.platform !== 'win32') img = img.resize({ width: 22, height: 22 });
  tray = new Tray(img);
  tray.setToolTip('Agenda équipe');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Ouvrir l'agenda", click: showWin },
    { label: 'Rechercher une mise à jour', click: checkUpdatesNow },
    { type: 'separator' },
    { label: 'Quitter', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', showWin);
}

/* ---------- échanges avec la page ---------- */
ipcMain.handle('agenda:info', () => ({ version: app.getVersion(), platform: process.platform, boot: bootOn(), canBoot: app.isPackaged }));
ipcMain.handle('agenda:boot', (_e, on) => setBoot(on));
ipcMain.on('agenda:notify', (_e, o) => { notify(o); if (win && !win.isFocused()) win.flashFrame(true); });
ipcMain.on('agenda:update', checkUpdatesNow);

/* ---------- démarrage ---------- */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWin);
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    protocol.handle('app', req => {
      const u = new URL(req.url);
      let p = decodeURIComponent(u.pathname);
      if (p === '/' || !p) p = '/index.html';
      if (u.host === 'agenda' && p === '/rappel.html') return net.fetch(pathToFileURL(path.join(__dirname, 'rappel.html')).toString());
      const file = path.normalize(path.join(WWW, p));
      if (u.host !== 'agenda' || !file.startsWith(WWW + path.sep)) return new Response('Introuvable', { status: 404 });
      return net.fetch(pathToFileURL(file).toString());
    });
    // première ouverture : l'agenda se lance avec Windows (réglable dans l'appli)
    if (app.isPackaged && readSettings().boot === undefined) setBoot(true);
    createTray();
    createWindow();
    setupUpdates();
  });
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => { /* reste dans la zone de notification */ });
}
