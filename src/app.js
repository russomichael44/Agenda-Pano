/* Agenda équipe – application Android (Capacitor).
   Reprise de la page « Agenda équipe » : agenda mensuel, saisie en langage naturel,
   notes avec photos, rappels, sauvegardes. Tout est stocké sur l'appareil ; en option,
   plusieurs appareils (téléphones Android, PC Windows) partagent le même agenda via une
   base Firebase Firestore.
   Les rappels sont de vraies notifications Android (elles sonnent même appli fermée). */
import { Capacitor, registerPlugin, SystemBars, SystemBarsStyle, SystemBarType } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Preferences } from '@capacitor/preferences';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { App } from '@capacitor/app';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import FB_DEFAULT from './firebase-config.js';
import { initializeApp, deleteApp } from 'firebase/app';
import { initializeFirestore, memoryLocalCache, doc, collection, query, where, setDoc, getDoc, onSnapshot, serverTimestamp, Timestamp, terminate, connectFirestoreEmulator } from 'firebase/firestore';

const NATIVE = Capacitor.isNativePlatform();
const DESK = (!NATIVE && window.agendaDesktop) || null; // application Windows (Electron, dossier desktop/)
const AgendaNative = registerPlugin('AgendaNative');

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const pYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addD = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const start = e => { const d = pYmd(e.date); if (e.heure) { const [h, m] = e.heure.split(':').map(Number); d.setHours(h, m); } else d.setHours(8, 0); return d; };
const fDay = s => { const d = pYmd(s); return JOURS[d.getDay()] + ' ' + d.getDate() + ' ' + MOIS[d.getMonth()]; };
const cap1 = s => s.replace(/^./, c => c.toUpperCase());
const hh = h => h.replace(':', 'h');
const RAP = { '-1': "Pas d'alerte", '0': "Alerte à l'heure", '15': 'Alerte 15 min avant', '30': 'Alerte 30 min avant', '60': 'Alerte 1 h avant', '120': 'Alerte 2 h avant', '1440': 'Alerte la veille' };
const rapL = r => RAP[r] ?? ('Alerte ' + r + ' min avant');
/* alerte à une heure choisie (champ « alerte » : AAAA-MM-JJTHH:MM, heure locale), à la place de l'avance */
const ALR = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d$/;
const alOk = s => { const m = ALR.exec(typeof s === 'string' ? s : ''); return !!m && ymd(pYmd(m[1])) === m[1]; };
const alAt = e => { const [d, h] = e.alerte.split('T'), x = pYmd(d), [H, M] = h.split(':').map(Number); x.setHours(H, M); return x; };
const hasAl = e => !e.fait && (e.alerte ? true : e.rappel >= 0);
const trigOf = e => e.alerte ? alAt(e).getTime() : start(e).getTime() - e.rappel * 60000;
/* « Alerte à 7h30 », « Alerte la veille à 18h00 », « Alerte le lundi 7 décembre à 9h00 » */
function alLabel(e) {
  if (!e.alerte) return rapL(e.rappel);
  const [d, h] = e.alerte.split('T'), n = Math.round((pYmd(e.date) - pYmd(d)) / 864e5);
  return 'Alerte ' + (n === 0 ? '' : n === 1 ? 'la veille ' : 'le ' + fDay(d) + ' ') + 'à ' + hh(h);
}
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* ---------- stockage : localStorage + copie dans les préférences Android ---------- */
const LS = 'agendaEquipe.v1', LSSEEN = 'agendaEquipe.seen', LSDR = 'agendaEquipe.draft', LSBK = 'agendaEquipe.backups', LSKEY = 'agendaEquipe.cleIA', LSSN = 'agendaEquipe.snooze';
const LSSYNC = 'agendaEquipe.sync', LSOUT = 'agendaEquipe.outbox', LSPHOUT = 'agendaEquipe.photoOut', LSNAME = 'agendaEquipe.prenom';
const MIRROR = [LS, LSBK, LSKEY, LSSYNC, LSOUT, LSPHOUT, LSNAME];
const lsGet = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
const lsSet = (k, v) => {
  const s = JSON.stringify(v);
  try { localStorage.setItem(k, s); } catch (e) { }
  if (NATIVE && MIRROR.includes(k)) Preferences.set({ key: k, value: s }).catch(() => { });
};
async function restoreMirror() {
  if (!NATIVE) return;
  for (const k of MIRROR) {
    try {
      const { value } = await Preferences.get({ key: k });
      if (value == null) continue;
      const local = localStorage.getItem(k);
      if (local == null) { localStorage.setItem(k, value); continue; }
      if (k === LS) { const a = JSON.parse(local), b = JSON.parse(value); if ((b && b.at || 0) > (a && a.at || 0)) localStorage.setItem(k, value); }
    } catch (e) { }
  }
}

/* ---------- photos : IndexedDB ---------- */
const idb = (() => {
  let p = null;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('agendaEquipe', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('photos');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = (mode, fn) => open().then(db => new Promise((res, rej) => {
    const t = db.transaction('photos', mode); const req = fn(t.objectStore('photos'));
    t.oncomplete = () => res(req && req.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  }));
  return {
    put: (id, blob) => tx('readwrite', s => s.put(blob, id)),
    get: id => tx('readonly', s => s.get(id)),
    del: id => tx('readwrite', s => s.delete(id)),
    keys: () => tx('readonly', s => s.getAllKeys()),
  };
})();
const photoURL = new Map(), photoWait = new Map(), photoMiss = new Map();
function photoSrc(id) {
  if (photoURL.has(id)) return Promise.resolve(photoURL.get(id));
  if (photoWait.has(id)) return photoWait.get(id);
  const p = (async () => {
    let b = null;
    try { b = await idb.get(id); } catch (e) { }
    if (!b && Date.now() - (photoMiss.get(id) || 0) > 60000) { b = await fetchPhoto(id); if (!b) photoMiss.set(id, Date.now()); }
    if (!b) return '';
    const u = URL.createObjectURL(b); photoURL.set(id, u); return u;
  })().finally(() => photoWait.delete(id));
  photoWait.set(id, p); return p;
}
function hydrate(root) {
  for (const img of root.querySelectorAll('img[data-photo]')) {
    if (img.getAttribute('src')) continue;
    photoSrc(img.dataset.photo).then(u => { if (u) img.src = u; else img.alt = fdb ? 'Photo en cours de réception…' : 'Photo introuvable'; });
  }
}

let nPhotos = [], phPending = 0;
let events = new Map(), notes = new Map(), me = lsGet(LSNAME) || null;
let view = today(); view.setDate(1); let sel = ymd(today()); let editId = null;
const seen = new Set(lsGet(LSSEEN) || []); const snooze = lsGet(LSSN) || {};

function clean(e) {
  const r = Number(e.rappel);
  return { titre: String(e.titre || 'Sans titre').slice(0, 200), date: /^\d{4}-\d{2}-\d{2}$/.test(e.date) ? e.date : ymd(today()), heure: /^\d{2}:\d{2}$/.test(e.heure || '') ? e.heure : '', rappel: Number.isFinite(r) ? r : 30, alerte: alOk(e.alerte) ? e.alerte : '', qui: String(e.qui || '').slice(0, 80), note: String(e.note || '').slice(0, 1000), fait: !!e.fait, by: e.by || null, at: e.at || Date.now() };
}
const list = () => [...events.entries()].map(([id, e]) => ({ id, ...e }));
const nlist = () => [...notes.entries()].map(([id, n]) => ({ id, ...n }));
const remD = n => /^\d{4}-\d{2}-\d{2}$/.test(n.rDate || '') ? n.rDate : '';
function cleanN(n) { const rDate = remD(n); return { titre: String(n.titre || '').slice(0, 200), rDate, rHeure: rDate && /^\d{2}:\d{2}$/.test(n.rHeure || '') ? n.rHeure : '', texte: String(n.texte || '').slice(0, 20000), couleur: [0, 1, 2, 3, 4].includes(+n.couleur) ? +n.couleur : 0, epingle: !!n.epingle, by: n.by || null, at: n.at || Date.now(), maj: n.maj || n.at || Date.now(), majBy: n.majBy || n.by || null, photos: Array.isArray(n.photos) ? n.photos.filter(x => typeof x === 'string' && x.length < 200 && !/[\s"'<>\\]/.test(x)).slice(0, 40) : [] }; }
function keepLocal() { lsSet(LS, { at: Date.now(), events: list(), notes: nlist() }); }
function loadLocal() {
  const bk = lsGet(LS);
  events = new Map(); notes = new Map();
  if (bk && Array.isArray(bk.events)) for (const e of bk.events) if (e && e.id) events.set(e.id, clean(e));
  if (bk && Array.isArray(bk.notes)) for (const n of bk.notes) if (n && n.id) notes.set(n.id, cleanN(n));
}

/* ---------- toast & confirm ---------- */
let tTimer;
function toast(msg, act, fn) { $('#tMsg').textContent = msg; const b = $('#tAct'); if (act) { b.hidden = false; b.textContent = act; b.onclick = () => { hideT(); fn(); }; } else b.hidden = true; $('#toast').classList.add('show'); clearTimeout(tTimer); tTimer = setTimeout(hideT, act ? 8000 : 4000); }
function hideT() { $('#toast').classList.remove('show'); }
function ask(text, yes = 'Oui', no = 'Garder') { return new Promise(res => { $('#cfText').textContent = text; $('#cfYes').textContent = yes; $('#cfNo').textContent = no; $('#cfOv').classList.add('show'); $('#cfYes').onclick = () => { $('#cfOv').classList.remove('show'); res(true); }; $('#cfNo').onclick = () => { $('#cfOv').classList.remove('show'); res(false); }; }); }

/* ---------- enregistrement ---------- */
function changed() { keepLocal(); autoBackup(); scheduleSoon(); }
function put(id, e) { events.set(id, e); changed(); render(); send('events/' + id, e); }
function del(id) { events.delete(id); changed(); render(); send('events/' + id, null); }
function putN(id, n) { notes.set(id, n); changed(); renderNotes(); renderNext(); send('notes/' + id, n); }
function delN(id) { notes.delete(id); changed(); renderNotes(); renderNext(); send('notes/' + id, null); }

/* ---------- synchronisation entre téléphones (Firebase Firestore) ----------
   Chaque modification part dans une file d'envoi gardée sur le téléphone (elle survit à une
   coupure de réseau ou à la fermeture de l'appli) puis est envoyée à la base. Les
   modifications des autres téléphones arrivent en direct. Les données d'une équipe sont
   rangées sous equipes/<code d'équipe>/ : le code, long et aléatoire, sert de clé. */
let syncCfg = lsGet(LSSYNC);            // { cfg: config Firebase, code: code d'équipe }
let outbox = lsGet(LSOUT) || {};         // 'events/<id>' ou 'notes/<id>' -> objet, ou null pour supprimer
let phOut = lsGet(LSPHOUT) || [];        // photos à envoyer
let fbApp = null, fdb = null, unsubs = [], synced = false, syncErr = '', appN = 0, warnedPerm = false, rulesOpen = false, warnedRules = false;
const inflight = new Map(), phInflight = new Set();
const saveOut = () => lsSet(LSOUT, outbox);
const fref = path => doc(fdb, 'equipes', syncCfg.code, ...path.split('/'));
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('délai dépassé'), { code: 'timeout' })), ms))]);
function warnPerm() { if (warnedPerm) return; warnedPerm = true; toast("L'agenda partagé refuse l'accès : vérifie les règles de la base Firestore (voir le mode d'emploi)."); }
function send(path, obj) { if (!syncCfg) return; outbox[path] = obj; saveOut(); refreshStat(); pushOne(path); }
function pushOne(path) {
  if (!fdb || !(path in outbox)) return;
  const obj = outbox[path]; if (inflight.get(path) === obj) return; inflight.set(path, obj);
  setDoc(fref(path), obj === null ? { del: true, sv: serverTimestamp() } : { ...obj, sv: serverTimestamp() })
    .then(() => { if (outbox[path] === obj) { delete outbox[path]; saveOut(); } syncErr = ''; })
    .catch(err => { syncErr = err && err.code || 'erreur'; if (syncErr === 'permission-denied') warnPerm(); })
    .finally(() => { if (inflight.get(path) === obj) inflight.delete(path); refreshStat(); });
}
function flushOut() { if (!fdb) return; for (const k of Object.keys(outbox)) pushOne(k); flushPhotos(); }
function queuePhoto(id) { if (!syncCfg || phOut.includes(id)) return; phOut.push(id); lsSet(LSPHOUT, phOut); refreshStat(); flushPhotos(); }
async function flushPhotos() {
  if (!fdb) return;
  for (const id of phOut.slice()) {
    if (phInflight.has(id)) continue; phInflight.add(id);
    try {
      let b = await idb.get(id);
      if (b) {
        let data = (await blobToDataURL(b)).split(',')[1];
        if (data.length > 1000000) { b = await shrink(b, 1024, .6); data = (await blobToDataURL(b)).split(',')[1]; }
        await setDoc(fref('photos/' + id), { data, type: b.type || 'image/jpeg', at: Date.now() });
      }
      phOut = phOut.filter(x => x !== id); lsSet(LSPHOUT, phOut);
    } catch (e) { syncErr = e && e.code || 'erreur'; if (syncErr === 'permission-denied') warnPerm(); }
    finally { phInflight.delete(id); refreshStat(); }
  }
}
async function savePhotoDoc(id, d) {
  const { data, type } = d.data();
  const b = await (await fetch('data:' + (type || 'image/jpeg') + ';base64,' + data)).blob();
  await idb.put(id, b); return b;
}
async function fetchPhoto(id) {
  if (!fdb) return null;
  try {
    const d = await withTimeout(getDoc(fref('photos/' + id)), 20000);
    if (d.exists()) return await savePhotoDoc(id, d);
  } catch (e) { if (e && e.code === 'permission-denied') return null; }
  watchPhoto(id); return null;
}
/* photo pas encore arrivée (l'autre téléphone est encore en train de l'envoyer) :
   on la guette et elle s'affiche dès qu'elle est là */
const photoWatch = new Map();
function watchPhoto(id) {
  if (!fdb || photoWatch.has(id) || photoWatch.size >= 40) return;
  const stop = () => { const u = photoWatch.get(id); photoWatch.delete(id); if (u) u(); };
  photoWatch.set(id, onSnapshot(fref('photos/' + id), async d => {
    if (!d.exists()) return;
    stop();
    try { await savePhotoDoc(id, d); photoMiss.delete(id); hydrate(document); } catch (e) { }
  }, stop));
}
function connectDb(cfg) {
  disconnectDb();
  fbApp = initializeApp(cfg, 'agenda' + (++appN));
  fdb = initializeFirestore(fbApp, { localCache: memoryLocalCache() });
  if (__EMU__) connectFirestoreEmulator(fdb, '127.0.0.1', 8080);
}
function disconnectDb() {
  unsubs.forEach(u => { try { u(); } catch (e) { } }); unsubs = []; synced = false;
  photoWatch.forEach(u => { try { u(); } catch (e) { } }); photoWatch.clear();
  if (fdb) terminate(fdb).catch(() => { }); if (fbApp) deleteApp(fbApp).catch(() => { });
  fdb = null; fbApp = null; inflight.clear();
}
/* Seules les modifications faites depuis la dernière réception sont téléchargées
   (champ « sv » posé par le serveur ; une suppression laisse une marque « del »),
   pour rester largement dans le quota gratuit même avec des années de tâches. */
function applyRemote(snap, col, map, cl) {
  let n = 0;
  for (const ch of snap.docChanges()) {
    const d = ch.doc;
    if (ch.type === 'removed' || d.metadata.hasPendingWrites || (col + '/' + d.id) in outbox) continue;
    const v = d.data();
    if (v.del) { if (map.delete(d.id)) n++; } else { map.set(d.id, cl(v)); n++; }
  }
  if (!snap.metadata.fromCache && syncCfg) {
    const last = syncCfg.last || {}; let hi = last[col] || { s: 0, n: 0 }, up = false;
    for (const d of snap.docs) {
      const t = d.metadata.hasPendingWrites ? null : d.get('sv');
      if (t && (t.seconds > hi.s || (t.seconds === hi.s && t.nanoseconds > hi.n))) { hi = { s: t.seconds, n: t.nanoseconds }; up = true; }
    }
    if (up) { syncCfg.last = { ...last, [col]: hi }; lsSet(LSSYNC, syncCfg); }
  }
  return n;
}
function listen() {
  const base = ['equipes', syncCfg.code], last = syncCfg.last || {};
  const since = col => where('sv', '>', last[col] ? new Timestamp(last[col].s, last[col].n) : new Timestamp(0, 0));
  const onErr = err => { syncErr = err && err.code || 'erreur'; if (syncErr === 'permission-denied') warnPerm(); refreshStat(); };
  unsubs.push(onSnapshot(query(collection(fdb, ...base, 'events'), since('events')), { includeMetadataChanges: true }, snap => {
    if (applyRemote(snap, 'events', events, clean)) { keepLocal(); autoBackup(); render(); check(); scheduleSoon(); }
    if (!snap.metadata.fromCache && !synced) { synced = true; syncErr = ''; }
    refreshStat();
  }, onErr));
  unsubs.push(onSnapshot(query(collection(fdb, ...base, 'notes'), since('notes')), { includeMetadataChanges: true }, snap => {
    if (applyRemote(snap, 'notes', notes, cleanN)) { keepLocal(); autoBackup(); renderNotes(); check(); scheduleSoon(); }
  }, onErr));
  flushOut();
  checkRules();
}
/* Les règles Firestore sont-elles publiées ? Une lecture hors de « equipes » doit être refusée.
   Si elle passe, la base est en « mode test » : ouverte à tous et bloquée par Firebase au bout de 30 jours. */
async function checkRules() {
  const db = fdb; if (!db) return;
  try { await withTimeout(getDoc(doc(db, 'controle-regles', 'x')), 15000); if (db === fdb) rulesOpen = true; }
  catch (e) { if (e && e.code === 'permission-denied') rulesOpen = false; }
  if (rulesOpen && !warnedRules) { warnedRules = true; toast("Base Firebase non protégée : publie les règles de sécurité (Réglages > Synchronisation)."); }
  showSyncState(); refreshStat();
}
/* Android : vérification de la base en arrière-plan (environ toutes les 15 min, appli fermée)
   pour que les tâches ajoutées sur les autres appareils sonnent aussi sur ce téléphone */
function bgSync(on, refresh = true) { if (!NATIVE) return; AgendaNative.backgroundSync({ on: !!on }).catch(() => { }); if (refresh) updateAlertState().catch(() => { }); }
function startSync() {
  if (!syncCfg) return;
  try { connectDb(syncCfg.cfg); listen(); } catch (e) { syncErr = 'config'; }
  refreshStat();
}
/* tout ce qui est sur ce téléphone part vers l'agenda partagé */
function uploadAllLocal() {
  for (const [id, e] of events) outbox['events/' + id] = e;
  for (const [id, n] of notes) { outbox['notes/' + id] = n; n.photos.forEach(p => { if (!phOut.includes(p)) phOut.push(p); }); }
  saveOut(); lsSet(LSPHOUT, phOut);
}
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function genCode() { const a = new Uint32Array(24); crypto.getRandomValues(a); let s = ''; for (let i = 0; i < 24; i++) { s += CODE_CHARS[a[i] % CODE_CHARS.length]; if (i % 4 === 3 && i < 23) s += '-'; } return s; }
function parseConfig(txt) {
  const c = {};
  for (const k of ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId']) {
    const m = String(txt).match(new RegExp('["\']?' + k + '["\']?\\s*[:=]\\s*["\']([^"\'\\s]+)["\']'));
    if (m) c[k] = m[1];
  }
  return c.apiKey && c.projectId && c.appId ? c : null;
}
const INV = 'AGENDA-EQUIPE:';
const b64u = s => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))));
function invitation() { return INV + b64u(JSON.stringify({ v: 1, c: syncCfg.cfg, t: syncCfg.code })); }
function parseInvitation(txt) {
  const m = String(txt).match(/AGENDA-EQUIPE:([A-Za-z0-9_-]+)/);
  if (!m) {
    // code d'équipe tapé à la main (base intégrée à l'appli) : 24 caractères, tirets et espaces facultatifs
    const c = String(txt).toUpperCase().replace(/[\s-]/g, '');
    if (c.length === 24 && [...c].every(ch => CODE_CHARS.includes(ch))) return { cfg: FB_DEFAULT, code: c.match(/.{4}/g).join('-') };
    return null;
  }
  try { const d = JSON.parse(unb64u(m[1])); if (d && d.c && d.c.apiKey && d.c.projectId && typeof d.t === 'string' && d.t.length >= 20) return { cfg: d.c, code: d.t }; } catch (e) { }
  return null;
}
function syncErrText(e) {
  const c = e && e.code;
  if (c === 'permission-denied') return "La base refuse l'accès : les règles Firestore ne sont pas en place (voir le mode d'emploi).";
  if (c === 'timeout' || c === 'unavailable') return "Pas de réponse de la base : vérifie la connexion internet et que la base Firestore est bien créée.";
  if (c === 'not-found') return "Base Firestore introuvable : crée-la dans la console Firebase (Firestore Database > Créer).";
  return 'Échec (' + (c || (e && e.message) || 'erreur') + ').';
}
async function createTeam() {
  const txt = $('#syCfg').value.trim(), cfg = txt ? parseConfig(txt) : FB_DEFAULT;
  if (!cfg) { $('#syErr').textContent = 'Configuration non reconnue : colle tout le bloc « firebaseConfig » (apiKey, projectId, appId…).'; return; }
  const code = genCode();
  $('#syErr').textContent = 'Connexion à la base…';
  try {
    connectDb(cfg); syncCfg = { cfg, code };
    await withTimeout(setDoc(fref('meta/info'), { creeLe: Date.now(), par: me || '' }), 20000);
  } catch (e) { disconnectDb(); syncCfg = null; $('#syErr').textContent = syncErrText(e); return; }
  lsSet(LSSYNC, syncCfg); uploadAllLocal(); listen(); bgSync(true);
  $('#syErr').textContent = ''; showSyncState(); refreshStat();
  toast("Agenda partagé créé. Invite maintenant l'autre appareil.");
  shareInvitation();
}
async function joinTeam() {
  const inv = parseInvitation($('#syInv').value);
  if (!inv) { $('#syErr').textContent = "Invitation non reconnue : colle tout le message reçu (avec AGENDA-EQUIPE:…), ou tape le code d'équipe de 24 caractères."; return; }
  $('#syErr').textContent = 'Connexion à la base…';
  try {
    connectDb(inv.cfg); syncCfg = inv;
    const d = await withTimeout(getDoc(fref('meta/info')), 20000);
    if (!d.exists()) throw Object.assign(new Error('inconnue'), { code: 'invitation' });
  } catch (e) { disconnectDb(); syncCfg = null; $('#syErr').textContent = e.code === 'invitation' ? "Cette invitation ne correspond à aucun agenda partagé." : syncErrText(e); return; }
  let merge = false;
  if (events.size || notes.size) {
    merge = await ask('Cet appareil contient déjà ' + events.size + ' tâche' + (events.size > 1 ? 's' : '') + ' et ' + notes.size + ' note' + (notes.size > 1 ? 's' : '') + '. Les ajouter à l\'agenda partagé ? Sinon, elles sont remplacées par l\'agenda partagé (une sauvegarde est faite avant).', 'Les ajouter', 'Remplacer');
    writeBackup(ymd(today()) + '_avant-synchro-' + pad(new Date().getHours()) + pad(new Date().getMinutes()));
  }
  lsSet(LSSYNC, syncCfg);
  if (merge) uploadAllLocal(); else { events = new Map(); notes = new Map(); keepLocal(); render(); }
  listen(); bgSync(true);
  $('#syErr').textContent = ''; showSyncState(); refreshStat();
  toast('Cet appareil est synchronisé avec l\'agenda partagé.');
}
async function stopSync() {
  if (!await ask("Arrêter la synchronisation sur cet appareil ? Il garde une copie de l'agenda, mais ne recevra plus les modifications des autres.", 'Arrêter')) return;
  disconnectDb(); syncCfg = null; rulesOpen = false; outbox = {}; phOut = []; lsSet(LSSYNC, null); saveOut(); lsSet(LSPHOUT, phOut); bgSync(false);
  showSyncState(); refreshStat(); toast('Synchronisation arrêtée sur cet appareil.');
}
async function shareInvitation() {
  const text = "Invitation à l'agenda partagé « Agenda équipe ». Dans l'appli : Réglages et sauvegardes > Synchronisation > Rejoindre, puis colle tout ce message.\n\n" + invitation();
  if (NATIVE) { try { await Share.share({ title: 'Invitation Agenda équipe', text, dialogTitle: 'Envoyer l\'invitation' }); return; } catch (e) { if (/cancel/i.test(String(e && e.message || e))) return; } }
  try { await navigator.clipboard.writeText(text); toast('Invitation copiée : colle-la dans un message.'); } catch (e) { toast("Impossible de partager l'invitation."); }
}
function showSyncState() {
  const on = !!syncCfg;
  $('#syncOff').hidden = on; $('#syncOn').hidden = !on;
  $('#syncState').className = 'state ' + (on ? 'ok' : '');
  $('#syncState').textContent = on ? 'Synchronisé avec l\'agenda partagé (projet ' + syncCfg.cfg.projectId + ').' : "Cet appareil n'est pas synchronisé.";
  $('#syName').value = me || '';
  const dflt = on && syncCfg.cfg.projectId === FB_DEFAULT.projectId;
  $('#syCodeP').hidden = !dflt; if (dflt) $('#syCode').textContent = syncCfg.code;
  $('#syRules').hidden = !(on && rulesOpen);
}

/* ---------- affichage ---------- */
function render() { renderCal(); renderDay(); renderNext(); renderNotes(); }
function byDay() { const m = {}; for (const e of list()) { (m[e.date] = m[e.date] || []).push(e); } for (const k in m) m[k].sort((a, b) => (a.heure || '00:00').localeCompare(b.heure || '00:00')); return m; }
function renderCal() {
  $('#mTitle').textContent = MOIS[view.getMonth()] + ' ' + view.getFullYear();
  const m = byDay(), t = ymd(today());
  let first = new Date(view); const off = (first.getDay() + 6) % 7; first = addD(first, -off);
  let h = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'].map(d => `<div class="wd">${d}</div>`).join('');
  for (let i = 0; i < 42; i++) {
    const d = addD(first, i), k = ymd(d), ev = m[k] || [];
    if (i === 35 && d.getMonth() !== view.getMonth()) break;
    const cls = ['day', d.getMonth() !== view.getMonth() ? 'out' : '', d.getDay() % 6 === 0 ? 'we' : '', k === t ? 'today' : '', k === sel ? 'sel' : ''].join(' ');
    h += `<button class="${cls}" data-d="${k}" aria-label="${fDay(k)}, ${ev.length} tâche${ev.length > 1 ? 's' : ''}"><span class="n"><span>${d.getDate()}</span></span>${ev.slice(0, 3).map(e => `<span class="chip${e.fait ? ' done' : ''}">${e.heure ? esc(hh(e.heure)) + ' ' : ''}${esc(e.titre)}</span>`).join('')}${ev.length > 3 ? `<span class="more">+${ev.length - 3}</span>` : ''}<span class="dots">${ev.slice(0, 4).map(() => '<i></i>').join('')}</span></button>`;
  }
  $('#cal').innerHTML = h;
}
const svgCal = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
const svgPhone = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/></svg>';
const svgEdit = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 20h4L19 9l-4-4L4 16v4z"/></svg>';
const svgDel = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
function renderDay() {
  const ev = byDay()[sel] || [];
  $('#dTitle').textContent = cap1(fDay(sel));
  $('#dCount').textContent = ev.length ? ev.length + ' tâche' + (ev.length > 1 ? 's' : '') : '';
  $('#dList').innerHTML = ev.length ? ev.map(e => `<div class="ev${e.fait ? ' done' : ''}" data-id="${esc(e.id)}">
    <input type="checkbox" class="tick" data-a="done" ${e.fait ? 'checked' : ''} aria-label="Marquer comme fait">
    <div><div class="h">${e.heure ? esc(hh(e.heure)) : 'Toute la journée'}</div><div class="t">${esc(e.titre)}</div>
    <div class="meta">${e.qui ? `<span>Pour ${esc(e.qui)}</span>` : ''}<span>${esc(alLabel(e))}</span>${typeof e.by === 'string' && e.by && syncCfg ? `<span>Ajouté par ${esc(e.by)}</span>` : ''}</div>
    ${e.note ? `<div class="meta">${esc(e.note)}</div>` : ''}</div>
    <div class="acts"><button class="ib" data-a="ics" aria-label="${NATIVE ? 'Ajouter au calendrier du téléphone' : 'Exporter vers un calendrier (.ics)'}" title="${NATIVE ? 'Ajouter au calendrier du téléphone' : 'Exporter vers un calendrier (Outlook, Google Agenda…)'}">${NATIVE ? svgPhone : svgCal}</button><button class="ib" data-a="edit" aria-label="Modifier">${svgEdit}</button><button class="ib" data-a="del" aria-label="Supprimer">${svgDel}</button></div></div>`).join('')
    : '<div class="empty">Rien de prévu ce jour-là. Ajoute une tâche avec la barre en haut.</div>';
}
function renderNext() {
  const now = Date.now();
  const up = [...list().filter(e => !e.fait && start(e).getTime() >= now - 3600000).map(e => ({ e, s: start(e).getTime() })),
    ...nlist().filter(n => n.rDate && nStart(n).getTime() >= now - 3600000).map(n => ({ n, s: nStart(n).getTime() }))].sort((a, b) => a.s - b.s).slice(0, 6);
  $('#next').innerHTML = up.length ? up.map(({ e, n }) => e ? `<button class="nx" data-d="${esc(e.date)}"><small>${esc(rel(e))}</small><span>${esc(e.titre)}</span></button>`
    : `<button class="nx" data-note="${esc(n.id)}"><small>${esc(nWhen(n))} · note</small><span>${esc(nTitle(n))}</span></button>`).join('') : '<div class="nx empty">Aucune tâche à venir. Ajoute la première ci-dessus.</div>';
}
function rel(e) {
  const s = start(e), t = today(), d = Math.round((pYmd(e.date) - t) / 864e5);
  const h = e.heure ? ' à ' + hh(e.heure) : '';
  if (d === 0) { const mn = Math.round((s - Date.now()) / 60000); if (e.heure && mn <= 0) return 'En cours'; if (e.heure && mn < 60) return 'Dans ' + mn + ' min'; return "Aujourd'hui" + h; }
  if (d === 1) return 'Demain' + h;
  if (d > 1 && d < 7) return cap1(JOURS[s.getDay()]) + h;
  return fDay(e.date) + h;
}

/* ---------- notes ---------- */
/* rappel d'une note : date (+ heure facultative, 8 h sinon), comme une tâche « à l'heure » */
const nRem = n => ({ date: n.rDate, heure: n.rHeure });
const nStart = n => start(nRem(n));
const noteKey = n => 'n:' + n.id + '@' + n.rDate + n.rHeure;
const isNoteKey = k => String(k).startsWith('n:');
const nLines = n => String(n.texte || '').split('\n').map(l => l.trim()).filter(Boolean);
const nTitle = n => (n.titre || nLines(n)[0] || 'Note').slice(0, 120);
const nExcerpt = n => (n.titre ? nLines(n) : nLines(n).slice(1)).join(' · ').slice(0, 300);
const nWhenText = n => n.rHeure ? 'Rappel de note à ' + hh(n.rHeure) : 'Rappel de note · ' + cap1(fDay(n.rDate));
/* « Aujourd'hui à 14h00 », « Demain », « Vendredi à 9h00 », « 3 janvier à 8h30 » */
function nWhen(n) {
  const d = Math.round((pYmd(n.rDate) - today()) / 864e5), h = n.rHeure ? ' à ' + hh(n.rHeure) : '';
  const day = d === 0 ? "aujourd'hui" : d === 1 ? 'demain' : d > 1 && d < 7 ? JOURS[pYmd(n.rDate).getDay()] : fDay(n.rDate);
  return cap1(day) + h;
}
function remLabel(n) {
  if (nStart(n).getTime() < Date.now() - 2 * 3600000) return 'Rappel passé : ' + fDay(n.rDate) + (n.rHeure ? ' à ' + hh(n.rHeure) : '');
  return 'Rappel : ' + nWhen(n).replace(/^./, c => c.toLowerCase());
}
const svgBell = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';
function openNote(id) {
  showTab('notes'); try { history.replaceState(null, '', '#notes'); } catch (e) { }
  if ($('#nQ').value) { $('#nQ').value = ''; renderNotes(); }
  const el = [...document.querySelectorAll('#nList .nt')].find(a => a.dataset.id === id);
  if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
}
const svgPin = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3h6l-1 6 4 4H6l4-4-1-6zM12 13v8"/></svg>';
let nEdit = null, nColor = 0;
function renderNotes() {
  $('#nCount').textContent = notes.size;
  const q = ($('#nQ').value || '').trim().toLowerCase();
  const arr = nlist().filter(n => !q || (n.titre + ' ' + n.texte).toLowerCase().includes(q)).sort((a, b) => (b.epingle - a.epingle) || (b.maj - a.maj));
  $('#nList').innerHTML = arr.length ? arr.map(n => `<article class="nt c${n.couleur}" data-id="${esc(n.id)}">
    ${n.titre ? `<h3>${n.epingle ? svgPin : ''}<span>${esc(n.titre)}</span></h3>` : (n.epingle ? `<h3>${svgPin}</h3>` : '')}${!n.titre && !n.texte && n.photos.length ? `<h3><span>Photo${n.photos.length > 1 ? 's' : ''}</span></h3>` : ''}
    ${n.texte ? `<div class="tx${n.texte.length > 600 ? ' clip' : ''}">${esc(n.texte)}</div>` : ''}
    ${n.photos.length ? `<div class="phs">${n.photos.map((p, i) => `<button class="ph" data-ph="${i}" aria-label="Voir la photo ${i + 1}"><img data-photo="${esc(p)}" alt="" loading="lazy"></button>`).join('')}</div>` : ''}
    ${n.rDate ? `<div class="rem${nStart(n).getTime() < Date.now() - 2 * 3600000 ? ' past' : ''}">${svgBell}<span>${esc(remLabel(n))}</span></div>` : ''}
    <div class="meta"><span>Modifiée le ${esc(new Date(n.maj).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</span>${typeof n.majBy === 'string' && n.majBy && syncCfg ? `<span>par ${esc(n.majBy)}</span>` : ''}</div>
    <div class="acts"><button class="ib" data-n="pin" aria-label="${n.epingle ? 'Désépingler' : 'Épingler'}" aria-pressed="${n.epingle}">${svgPin}</button><button class="ib" data-n="copy" aria-label="Copier le texte"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg></button><button class="ib" data-n="edit" aria-label="Modifier">${svgEdit}</button><button class="ib" data-n="del" aria-label="Supprimer">${svgDel}</button></div>
  </article>`).join('') : `<div class="empty">${q ? 'Aucune note ne correspond.' : 'Pas encore de note. Écris la première à gauche.'}</div>`;
  hydrate($('#nList'));
}
function setColor(c) { nColor = c; for (const b of document.querySelectorAll('#sw button')) b.setAttribute('aria-pressed', String(+b.dataset.c === c)); }
let nTimer = null;
function nInput() { $('#nState').textContent = 'Enregistrement…'; clearTimeout(nTimer); nTimer = setTimeout(nFlush, 700); }
function nFlush() {
  clearTimeout(nTimer); nTimer = null;
  const x = $('#nX').value.trim(), t = $('#nT').value.trim(); if (!x && !t && !nPhotos.length && !nEdit) { $('#nState').textContent = "La note s'enregistre toute seule pendant que tu écris."; return; }
  if (!nEdit) { nEdit = newId(); $('#nfTitle').textContent = 'Note en cours'; }
  const base = notes.get(nEdit) || { by: me, at: Date.now(), epingle: false };
  const rd = $('#nRD').value, rh = rd ? $('#nRH').value : '';
  if (base.titre === t && base.texte === x && base.couleur === nColor && JSON.stringify(base.photos || []) === JSON.stringify(nPhotos) && (base.rDate || '') === rd && (base.rHeure || '') === rh) { $('#nState').textContent = 'Enregistré automatiquement'; return; }
  putN(nEdit, cleanN({ ...base, titre: t, texte: x, couleur: nColor, photos: nPhotos.slice(), rDate: rd, rHeure: rh, maj: Date.now(), majBy: me }));
  $('#nState').textContent = 'Enregistré automatiquement à ' + new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}
$('#sw').addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (b) { setColor(+b.dataset.c); if (nEdit || $('#nX').value.trim() || $('#nT').value.trim()) nInput(); } });
$('#nT').addEventListener('input', nInput); $('#nX').addEventListener('input', nInput);
const remUi = () => { $('#nRX').hidden = !$('#nRD').value; };
function remInput() { remUi(); if (nEdit || $('#nX').value.trim() || $('#nT').value.trim()) nInput(); }
$('#nRD').addEventListener('change', remInput); $('#nRH').addEventListener('change', remInput);
$('#nRX').addEventListener('click', () => { $('#nRD').value = ''; $('#nRH').value = ''; remInput(); });
$('#nQ').addEventListener('input', renderNotes);
function endNEdit() { nEdit = null; nPhotos = []; renderPh(); $('#nForm').reset(); remUi(); setColor(0); $('#nfTitle').textContent = 'Nouvelle note'; $('#nState').textContent = "La note s'enregistre toute seule pendant que tu écris."; }
$('#nForm').addEventListener('submit', e => { e.preventDefault(); if (phPending) { toast("Attends la fin de l'enregistrement des photos."); return; } const had = !!nEdit || !!$('#nX').value.trim() || nPhotos.length > 0; nFlush(); endNEdit(); if (had) toast('Note enregistrée.'); $('#nT').focus(); });
$('#nList').addEventListener('click', async e => {
  const ph = e.target.closest('[data-ph]'); if (ph) { const n = notes.get(ph.closest('.nt').dataset.id); if (n) openLb(n.photos, +ph.dataset.ph); return; }
  const a = e.target.closest('[data-n]'); if (!a) return; const id = a.closest('.nt').dataset.id; const n = notes.get(id); if (!n) return;
  if (a.dataset.n === 'pin') putN(id, { ...n, epingle: !n.epingle });
  if (a.dataset.n === 'copy') { try { await navigator.clipboard.writeText((n.titre ? n.titre + '\n' : '') + n.texte); toast('Texte copié.'); } catch (err) { toast('Copie impossible ici.'); } }
  if (a.dataset.n === 'edit') { if (nTimer) nFlush(); nEdit = id; nPhotos = n.photos.slice(); renderPh(); $('#nT').value = n.titre; $('#nX').value = n.texte; $('#nRD').value = n.rDate; $('#nRH').value = n.rHeure; remUi(); setColor(n.couleur); $('#nfTitle').textContent = 'Modifier la note'; $('#nState').textContent = "Les changements s'enregistrent tout seuls."; $('#nCard').scrollIntoView({ behavior: 'smooth' }); $('#nX').focus({ preventScroll: true }); }
  if (a.dataset.n === 'del') { if (!await ask('Supprimer la note' + (n.titre ? ' « ' + n.titre + ' »' : '') + ' ?', 'Supprimer')) return; const old = { ...n }; if (nEdit === id) { clearTimeout(nTimer); nTimer = null; endNEdit(); } delN(id); toast('Note supprimée.', 'Annuler', () => putN(id, old)); }
});

/* ---------- photos ---------- */
function renderPh() {
  $('#nPh').innerHTML = nPhotos.map((p, i) => `<div class="ph"><img data-photo="${esc(p)}" alt="Photo ${i + 1}"><button type="button" class="x" data-rm="${i}" aria-label="Retirer la photo ${i + 1}">×</button></div>`).join('') + Array.from({ length: phPending }, () => '<div class="ph up">Enregistrement…</div>').join('');
  hydrate($('#nPh'));
}
async function shrink(f, max = 1280, q = .78) {
  try { const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' }); const k = Math.min(1, max / Math.max(bmp.width, bmp.height)); const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); if (bmp.close) bmp.close(); const b = await new Promise(r => c.toBlob(r, 'image/jpeg', q)); return b || f; } catch (e) { return f; }
}
async function addPhotos(files) {
  const arr = [...files].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(f.name));
  if (!arr.length) return;
  const target = nEdit; phPending += arr.length; renderPh(); $('#nState').textContent = 'Enregistrement de ' + arr.length + ' photo' + (arr.length > 1 ? 's' : '') + '…';
  for (const f of arr) {
    try {
      const b = await shrink(f); const id = 'ph' + newId(); await idb.put(id, b); queuePhoto(id);
      if (nEdit === target || (!target && nEdit)) { nPhotos.push(id); } else { const n = notes.get(target); if (n) putN(target, cleanN({ ...n, photos: [...n.photos, id], maj: Date.now(), majBy: me })); }
    } catch (e) { toast("Photo non enregistrée (mémoire pleine ?)."); }
    finally { phPending--; renderPh(); nFlush(); }
  }
}
$('#phCamB').onclick = () => $('#phCam').click();
$('#phGalB').onclick = () => $('#phGal').click();
for (const id of ['#phCam', '#phGal']) $(id).addEventListener('change', e => { const f = [...e.target.files]; e.target.value = ''; addPhotos(f); });
$('#nPh').addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) { nPhotos.splice(+b.dataset.rm, 1); renderPh(); nFlush(); return; } const img = e.target.closest('.ph img'); if (img) { const i = [...$('#nPh').querySelectorAll('.ph img')].indexOf(img); openLb(nPhotos, i); } });
let lbList = [], lbI = 0;
function openLb(listP, i) { hideT(); lbList = listP.slice(); lbI = i; showLb(); $('#lbOv').classList.add('show'); $('#lbClose').focus(); }
function showLb() { if (!lbList.length) return closeLb(); lbI = (lbI + lbList.length) % lbList.length; const id = lbList[lbI]; $('#lbImg').removeAttribute('src'); photoSrc(id).then(u => { if (lbList[lbI] === id && u) $('#lbImg').src = u; }); $('#lbCount').textContent = (lbI + 1) + ' / ' + lbList.length; const one = lbList.length < 2; $('#lbPrev').hidden = one; $('#lbNext').hidden = one; }
function closeLb() { $('#lbOv').classList.remove('show'); $('#lbImg').removeAttribute('src'); }
$('#lbPrev').onclick = () => { lbI--; showLb(); }; $('#lbNext').onclick = () => { lbI++; showLb(); }; $('#lbClose').onclick = closeLb;
$('#lbOv').addEventListener('click', e => { if (e.target.id === 'lbOv') closeLb(); });
{ let x0 = null; $('#lbOv').addEventListener('touchstart', e => { x0 = e.touches[0].clientX; }, { passive: true }); $('#lbOv').addEventListener('touchend', e => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null; if (Math.abs(dx) > 50) { lbI += dx < 0 ? 1 : -1; showLb(); } }, { passive: true }); }
/* photos qui ne servent plus à aucune note ni sauvegarde : on libère la place */
async function cleanPhotos() {
  try {
    const used = new Set(phOut); for (const n of notes.values()) n.photos.forEach(p => used.add(p)); nPhotos.forEach(p => used.add(p));
    const all = bkAll(); for (const k in all) { try { const d = JSON.parse(all[k].data); (d.notes || []).forEach(n => (n.photos || []).forEach(p => used.add(p))); } catch (e) { } }
    for (const k of await idb.keys()) if (!used.has(k)) await idb.del(k);
  } catch (e) { }
}

function showTab(t) {
  const no = t === 'notes'; $('#agView').hidden = no; $('#noView').hidden = !no; $('#agHead').hidden = no;
  $('#tabAg').setAttribute('aria-selected', String(!no)); $('#tabNo').setAttribute('aria-selected', String(no));
}
document.querySelector('.tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (!b) return; showTab(b.dataset.tab); try { history.replaceState(null, '', b.dataset.tab === 'notes' ? '#notes' : '#agenda'); } catch (err) { } });
showTab(location.hash === '#notes' ? 'notes' : 'agenda');

/* ---------- interactions ---------- */
$('#cal').addEventListener('click', e => { const b = e.target.closest('.day'); if (!b) return; sel = b.dataset.d; if (!editId) $('#fD').value = sel; const d = pYmd(sel); if (d.getMonth() !== view.getMonth()) { view = new Date(d.getFullYear(), d.getMonth(), 1); } render(); if (innerWidth < 860) $('#dTitle').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
$('#next').addEventListener('click', e => { const nb = e.target.closest('.nx[data-note]'); if (nb) { openNote(nb.dataset.note); return; } const b = e.target.closest('.nx[data-d]'); if (!b) return; goTo(b.dataset.d); });
function goTo(k) { sel = k; if (!editId) $('#fD').value = k; const d = pYmd(k); view = new Date(d.getFullYear(), d.getMonth(), 1); render(); }
$('#prev').onclick = () => { view = new Date(view.getFullYear(), view.getMonth() - 1, 1); renderCal(); };
$('#nextM').onclick = () => { view = new Date(view.getFullYear(), view.getMonth() + 1, 1); renderCal(); };
$('#todayBtn').onclick = () => goTo(ymd(today()));
$('#dList').addEventListener('click', async ev => {
  const a = ev.target.closest('[data-a]'); if (!a) return; const id = a.closest('.ev').dataset.id; const e = events.get(id); if (!e) return;
  if (a.dataset.a === 'done') { put(id, { ...e, fait: a.checked }); }
  if (a.dataset.a === 'del') { const old = { ...e }; if (editId === id) endEdit(); if (!await ask('Supprimer « ' + e.titre + ' » du ' + fDay(e.date) + (e.heure ? ' à ' + hh(e.heure) : '') + ' ?', 'Supprimer')) return; del(id); toast('Tâche supprimée.', 'Annuler', () => put(id, old)); }
  if (a.dataset.a === 'edit') { startEdit(id); }
  if (a.dataset.a === 'ics') { toPhoneCalendar({ id, ...e }); }
});
function startEdit(id) {
  const e = events.get(id); if (!e) return; editId = id; $('#edOv').classList.add('show');
  $('#fT').value = e.titre; $('#fD').value = e.date; $('#fH').value = e.heure; $('#fQ').value = e.qui; $('#fN').value = e.note;
  $('#fAD').value = ''; $('#fAH').value = ''; $('#fR').value = String(e.rappel);
  if (e.alerte) { $('#fR').value = 'x'; [$('#fAD').value, $('#fAH').value] = e.alerte.split('T'); }
  else if ($('#fR').value !== String(e.rappel)) { if (e.rappel >= 0) { $('#fR').value = 'x'; alertFill(e.rappel); } else $('#fR').value = '-1'; }
  lastR = $('#fR').value === 'x' ? '30' : $('#fR').value; fDprev = e.date; alertUi();
  $('#fT').focus({ preventScroll: true }); saveDraft();
}
/* alerte à une heure choisie : jour + heure, proposés à partir de l'alerte choisie avant */
let lastR = '30', fDprev = '';
function alertUi() { const x = $('#fR').value === 'x'; $('#fAW').hidden = !x; $('#fAD').required = x; $('#fAH').required = x; }
function alertFill(r) {
  if (!$('#fD').value) return;
  const t = new Date(start({ date: $('#fD').value, heure: $('#fH').value }).getTime() - Math.max(0, +r || 0) * 60000);
  $('#fAD').value = ymd(t); $('#fAH').value = pad(t.getHours()) + ':' + pad(t.getMinutes());
}
$('#fR').addEventListener('change', () => { if ($('#fR').value === 'x') { if (!$('#fAH').value) alertFill(lastR); } else lastR = $('#fR').value; alertUi(); });
/* la tâche change de jour : l'alerte choisie suit (même écart en jours) */
$('#fD').addEventListener('change', () => {
  const d = $('#fD').value;
  if ($('#fR').value === 'x' && alOk($('#fAD').value + 'T00:00') && alOk(fDprev + 'T00:00') && alOk(d + 'T00:00')) $('#fAD').value = ymd(addD(pYmd($('#fAD').value), Math.round((pYmd(d) - pYmd(fDprev)) / 864e5)));
  if (d) fDprev = d;
});
let dTimer = null;
const FIELDS = ['fT', 'fD', 'fH', 'fR', 'fAD', 'fAH', 'fQ', 'fN'];
function saveDraft() { clearTimeout(dTimer); dTimer = null; const d = { ia: $('#ia').value, editId }; for (const f of FIELDS) d[f] = $('#' + f).value; lsSet(LSDR, d); }
function draftSoon() { clearTimeout(dTimer); dTimer = setTimeout(saveDraft, 400); }
$('#form').addEventListener('input', draftSoon); $('#ia').addEventListener('input', draftSoon);
function endEdit() { editId = null; $('#form').reset(); $('#fR').value = '30'; lastR = '30'; alertUi(); $('#fD').value = sel; fDprev = sel; $('#edOv').classList.remove('show'); saveDraft(); }
$('#fCancel').onclick = endEdit;
$('#form').addEventListener('submit', ev => {
  ev.preventDefault();
  if (!editId || !events.get(editId)) { endEdit(); return; }
  const base = events.get(editId);
  const ax = $('#fR').value === 'x', alerte = ax ? ($('#fAD').value || $('#fD').value) + 'T' + $('#fAH').value : '';
  const e = clean({ ...base, titre: $('#fT').value.trim(), date: $('#fD').value, heure: $('#fH').value, rappel: ax ? 0 : $('#fR').value, alerte, qui: $('#fQ').value.trim(), note: $('#fN').value.trim() });
  // avance équivalente gardée dans « rappel » : les appareils pas encore à jour sonnent à la même heure
  if (e.alerte) e.rappel = Math.max(0, Math.round((start(e) - alAt(e)) / 60000));
  const id = editId; put(id, e); endEdit(); goTo(e.date); toast('Tâche modifiée.');
});

/* ---------- IA (facultative, avec une clé API Claude) ---------- */
let aiKey = '';
const aiClient = () => new Anthropic({ apiKey: aiKey, dangerouslyAllowBrowser: true, maxRetries: 1, timeout: 45000 });
const Element = z.object({
  type: z.enum(['rdv', 'note']),
  titre: z.string(), texte: z.string(), date: z.string(), heure: z.string(),
  journee: z.boolean(), rappel: z.number().int().nullable(), qui: z.string(), note: z.string(),
});
const Reponse = z.object({ elements: z.array(Element) });
function calendarText() { let s = ''; const t = today(); for (let i = 0; i < 120; i++) { const d = addD(t, i); s += ymd(d) + ' ' + JOURS[d.getDay()] + '\n'; } return s; }
async function askAI(txt) {
  const n = new Date();
  const prompt = `Tu ranges ce qu'écrit un membre d'une entreprise (atelier de communication visuelle : flocage, enseignes, impression, pose) dans son agenda partagé ou dans ses notes.
Maintenant : ${JOURS[n.getDay()]} ${n.getDate()} ${MOIS[n.getMonth()]} ${n.getFullYear()}, ${pad(n.getHours())}:${pad(n.getMinutes())} (heure de Paris).
Calendrier des 120 prochains jours (date jour) :
${calendarText()}
Texte écrit :
"""${txt}"""

Réponds avec la liste "elements". Chaque élément a tous les champs :
- type "rdv" : titre, date (AAAA-MM-JJ ou vide), heure (HH:MM ou vide), journee, rappel, qui, note ; texte vide.
- type "note" : texte ; titre, date, heure, qui, note vides, journee false, rappel null.

Règles :
- Par défaut UN SEUL élément. Plusieurs éléments seulement si le texte décrit clairement plusieurs rendez-vous à des moments différents. Ne crée jamais deux fois le même rendez-vous.
- type "note" : pense-bête sans aucun jour ni heure (prendre le perfo, acheter du vinyle, penser à rappeler Paul, commander de l'encre, un code, une info). texte = la phrase propre, avec une majuscule.
- type "rdv" : dès qu'un jour ou une heure est dit, ou si c'est clairement un chantier ou un rendez-vous (flocage, pose, livraison, rdv, réunion, client, installation, métré) même sans date.
- Un objet à prendre ou un détail lié à un rendez-vous va dans "note" de ce rendez-vous, jamais dans un élément à part.
- N'invente JAMAIS la date ni l'heure : "date" vide si aucun jour n'est dit, "heure" vide si aucune heure n'est dite. "journee": true seulement si le texte dit "toute la journée".
- titre : court et clair, majuscule, sans date ni heure (ex. "Flocage camion MGS"). Garde les noms de clients.
- Jour de semaine + numéro ("vendredi 10") : la date des 60 premiers jours du calendrier où les deux correspondent. S'il n'y en a pas, la prochaine date avec ce numéro, et écris dans note : "À vérifier : le 10 est un dimanche, pas un vendredi." (vrais jours).
- Numéro seul ("le 18") : la prochaine date avec ce numéro. Jour seul ("lundi") : le prochain. "demain", "après-demain", "la semaine prochaine" : relatif à maintenant.
- Heures : "9h", "9h00", "14h30", "midi" (12:00), "matin" seul = 08:00, "après-midi" seul = 14:00.
- "rappel 1h avant" = 60, "la veille" = 1440, "pas de rappel" = -1 ; sinon null.
- Personne chargée ("pour Nadine", "Marc s'en occupe") : qui.`;
  const r = await aiClient().messages.parse({
    model: 'claude-opus-5-5',
    max_tokens: 8000,
    output_config: { effort: 'low', format: zodOutputFormat(Reponse) },
    messages: [{ role: 'user', content: prompt }],
  });
  if (r.stop_reason === 'refusal' || !r.parsed_output) return null;
  const out = [];
  for (const e of r.parsed_output.elements) {
    if (e.type === 'note') { const t = String(e.texte || e.titre || '').trim(); if (t) out.push({ type: 'note', texte: t }); continue; }
    if (!e.titre) continue;
    out.push({ type: 'rdv', titre: String(e.titre), date: /^\d{4}-\d{2}-\d{2}$/.test(e.date || '') ? e.date : '', heure: /^\d{2}:\d{2}$/.test(e.heure || '') ? e.heure : '', allDay: !!e.journee, rappel: e.rappel ?? null, qui: e.qui || '', note: e.note || '' });
  }
  return out;
}
function localParse(t) {
  const s = t.toLowerCase(); let d = null, heure = '', note = ''; let rest = t;
  const tm = s.match(/\b(\d{1,2})\s*(?:h|:)\s*(\d{2})?\b/);
  if (tm) { heure = pad(Math.min(23, +tm[1])) + ':' + pad(Math.min(59, +(tm[2] || 0))); rest = rest.replace(new RegExp(tm[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), ' '); }
  else if (/\bmidi\b/.test(s)) { heure = '12:00'; rest = rest.replace(/midi/i, ' '); }
  let qui = ''; const qm = rest.match(/(?:^|\s)pour\s+([A-ZÀ-Ý][\wÀ-ÿ'-]*)/);
  if (qm) { qui = qm[1]; rest = rest.replace(qm[0], ' '); }
  const T = today();
  if (/apr[eè]s[- ]demain/.test(s)) { d = addD(T, 2); rest = rest.replace(/apr[eè]s[- ]demain/i, ' '); }
  else if (/\bdemain\b/.test(s)) { d = addD(T, 1); rest = rest.replace(/demain/i, ' '); }
  else if (/aujourd/.test(s)) { d = T; rest = rest.replace(/aujourd'?\s?hui/i, ' '); }
  const wd = JOURS.findIndex(j => new RegExp('\\b' + j + '\\b').test(s));
  if (wd >= 0) rest = rest.replace(new RegExp(JOURS[wd], 'i'), ' ');
  const s2 = s.replace(/\b\d{1,2}\s*(?:h|:)\s*\d{0,2}\b/g, ' ');
  const dm = s2.match(new RegExp('\\b(\\d{1,2})(?:er)?\\b(?:\\s+(' + MOIS.join('|') + '))?'));
  if (!d && dm) {
    const day = +dm[1], mo = dm[2] ? MOIS.indexOf(dm[2]) : -1;
    rest = rest.replace(new RegExp('\\b' + dm[0].replace(/\s+/g, '\\s+') + '\\b', 'i'), ' ');
    for (const useWd of [true, false]) { for (let i = 0; i < (useWd && mo < 0 ? 60 : 400) && !d; i++) { const x = addD(T, i); if (x.getDate() === day && (mo < 0 || x.getMonth() === mo) && (!useWd || wd < 0 || x.getDay() === wd)) d = x; } if (d) break; }
    if (d && wd >= 0 && d.getDay() !== wd) note = 'À vérifier : le ' + day + ' est un ' + JOURS[d.getDay()] + ', pas un ' + JOURS[wd] + '.';
  } else if (!d && wd >= 0) { for (let i = 0; i < 8 && !d; i++) { const x = addD(T, i); if (x.getDay() === wd && (i > 0 || (heure && heure > pad(new Date().getHours()) + ':' + pad(new Date().getMinutes())))) d = x; } }
  if (!d && !heure && !/(rdv|rendez|flocage|pose|livraison|r[ée]union|chantier|client|install|m[ée]tr[ée])/i.test(t)) { const x = t.trim(); return [{ type: 'note', texte: x[0].toUpperCase() + x.slice(1) }]; }
  for (let k = 0; k < 2; k++) rest = rest.replace(/(^|\s)(le|à|a|pour|prochain|prochaine)(?=\s|$)/gi, ' ').replace(/\s+/g, ' ').trim().replace(/[,.\-–]+$/, '').trim();
  if (!rest) rest = 'Tâche';
  return [{ type: 'rdv', titre: rest[0].toUpperCase() + rest.slice(1), date: d ? ymd(d) : '', heure, allDay: /toute la journ/i.test(t), rappel: null, qui, note }];
}
let busy = false;
$('#iaForm').addEventListener('submit', async ev => {
  ev.preventDefault(); if (busy) return; const txt = $('#ia').value.trim(); if (!txt) { $('#ia').focus(); return; }
  busy = true; const go = $('#go'); go.disabled = true; const goH = go.innerHTML; go.textContent = '…'; go.setAttribute('aria-label', aiKey ? "L'IA réfléchit" : 'Ajout en cours');
  let found = null;
  if (aiKey) {
    try { found = await askAI(txt); }
    catch (e) {
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) toast("Clé API refusée : j'utilise la lecture simple. Vérifie la clé dans les réglages.");
      else if (e instanceof Anthropic.RateLimitError) toast("L'IA est très sollicitée, j'utilise la lecture simple.");
      else if (e instanceof Anthropic.APIConnectionError) toast("Pas de connexion : j'utilise la lecture simple.");
      else toast("L'IA n'a pas répondu : j'utilise la lecture simple.");
    }
  }
  if (!found || !found.length) found = localParse(txt);
  setIa(''); saveDraft();
  try { await handleItems(found); } finally { busy = false; go.disabled = false; go.innerHTML = goH; go.removeAttribute('aria-label'); }
});
const keyE = e => e.titre.trim().toLowerCase() + '|' + e.date + '|' + e.heure;
function addEvent(r) {
  const e = clean({ ...r, heure: r.allDay ? '' : r.heure, rappel: r.rappel == null ? 30 : r.rappel, by: me, at: Date.now(), fait: false });
  if (list().some(x => keyE(x) === keyE(e))) return null;
  const id = newId(); put(id, e); return id;
}
function addNote(t) {
  t = String(t || '').trim(); if (!t) return null; t = t[0].toUpperCase() + t.slice(1);
  if (nlist().some(n => n.texte.trim().toLowerCase() === t.toLowerCase())) return null;
  const id = newId(); putN(id, cleanN({ titre: '', texte: t, couleur: 1, by: me, at: Date.now(), maj: Date.now(), majBy: me })); return id;
}
async function handleItems(items) {
  const ev = [], nt = [], dup = [];
  for (const it of items) {
    if (it.type === 'note') { const id = addNote(it.texte); id ? nt.push(id) : dup.push(it.texte); continue; }
    let r = it;
    if (!r.date || (!r.heure && !r.allDay)) {
      const res = await complete(r);
      if (res.action === 'skip') continue;
      if (res.action === 'note') { const id = addNote(res.texte); id ? nt.push(id) : dup.push(res.texte); continue; }
      r = res.it;
    }
    const id = addEvent(r); id ? ev.push(id) : dup.push(r.titre);
  }
  let msg = '';
  if (ev.length === 1 && !nt.length) { const e = events.get(ev[0]); msg = 'Ajouté : ' + e.titre + ' — ' + fDay(e.date) + (e.heure ? ' à ' + hh(e.heure) : ', toute la journée') + (/^À vérifier/.test(e.note) ? '. ' + e.note : ''); }
  else if (nt.length === 1 && !ev.length) { msg = 'Ajouté aux notes : ' + notes.get(nt[0]).texte.slice(0, 70); }
  else if (ev.length || nt.length) { const n = ev.length + nt.length; msg = [ev.length ? ev.length + ' rendez-vous' : '', nt.length ? nt.length + ' note' + (nt.length > 1 ? 's' : '') : ''].filter(Boolean).join(' et ') + ' ajouté' + (n > 1 ? 's' : '') + '.'; }
  if (dup.length) msg = msg ? msg + ' (déjà présent : ' + dup[0] + ')' : 'Déjà enregistré : ' + dup[0];
  if (ev.length) goTo(events.get(ev[0]).date);
  if (msg) toast(msg, (ev.length || nt.length) ? 'Annuler' : null, () => { ev.forEach(del); nt.forEach(delN); });
}

/* ---------- compléter un rendez-vous incomplet ---------- */
let cpRes = null, cpAllDay = false, cpState = null;
const HOURS = ['08:00', '09:00', '10:00', '11:00', '14:00', '15:00', '16:00', '17:00'];
function complete(r) {
  return new Promise(res => {
    cpRes = res; cpAllDay = false; cpState = { ...r }; hideT();
    const needD = !r.date, needH = !r.heure && !r.allDay;
    $('#cpTitle').textContent = needD && needH ? 'Quel jour et à quelle heure ?' : needD ? 'Quel jour ?' : 'À quelle heure ?';
    $('#cpSub').textContent = needD && needH ? "Tu n'as pas dit le jour ni l'heure." : needD ? "Tu n'as pas dit le jour" + (r.heure ? ' (heure : ' + hh(r.heure) + ')' : '') + '.' : "Tu n'as pas dit l'heure (" + fDay(r.date) + ').';
    $('#cpT').value = r.titre; $('#cpErr').textContent = '';
    $('#cpDay').hidden = !needD; $('#cpHour').hidden = !needH;
    $('#cpD').value = r.date || ''; $('#cpH').value = r.heure || '';
    const T = today();
    $('#cpDays').innerHTML = Array.from({ length: 8 }, (_, i) => { const d = addD(T, i); const l = i === 0 ? "Aujourd'hui" : i === 1 ? 'Demain' : JOURS[d.getDay()].slice(0, 3) + '. ' + d.getDate(); return `<button type="button" data-v="${ymd(d)}" aria-pressed="false">${l}</button>`; }).join('');
    $('#cpHours').innerHTML = HOURS.map(h => `<button type="button" data-v="${h}" aria-pressed="false">${h.replace(':00', 'h')}</button>`).join('') + '<button type="button" data-v="jour" aria-pressed="false">Toute la journée</button>';
    $('#cpOv').classList.add('show');
    setTimeout(() => { const b = needD ? $('#cpDays button') : $('#cpHours button'); b && b.focus(); }, 50);
  });
}
function cpMark(box, v) { for (const b of box.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === v)); }
$('#cpDays').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $('#cpD').value = b.dataset.v; cpMark($('#cpDays'), b.dataset.v); $('#cpErr').textContent = ''; });
$('#cpHours').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.v === 'jour') { cpAllDay = true; $('#cpH').value = ''; } else { cpAllDay = false; $('#cpH').value = b.dataset.v; } cpMark($('#cpHours'), b.dataset.v); $('#cpErr').textContent = ''; });
$('#cpD').addEventListener('input', () => cpMark($('#cpDays'), $('#cpD').value));
$('#cpH').addEventListener('input', () => { cpAllDay = false; cpMark($('#cpHours'), $('#cpH').value); });
function cpEnd(v) { $('#cpOv').classList.remove('show'); const r = cpRes; cpRes = null; if (r) r(v); }
$('#cpAdd').onclick = () => {
  const d = $('#cpD').value, h = $('#cpH').value, t = $('#cpT').value.trim() || cpState.titre;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) { $('#cpErr').textContent = 'Choisis le jour.'; return; }
  if (!$('#cpHour').hidden && !h && !cpAllDay) { $('#cpErr').textContent = "Choisis l'heure, ou « Toute la journée »."; return; }
  cpEnd({ action: 'add', it: { ...cpState, titre: t, date: d, heure: $('#cpHour').hidden ? cpState.heure : h, allDay: $('#cpHour').hidden ? cpState.allDay : cpAllDay } });
};
$('#cpNote').onclick = () => { const t = $('#cpT').value.trim() || cpState.titre; cpEnd({ action: 'note', texte: [t, cpState.note].filter(Boolean).join(' — ') }); };
$('#cpSkip').onclick = () => cpEnd({ action: 'skip' });

/* ---------- zone de saisie ---------- */
function growIa() { const el = $('#ia'); el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, innerHeight * .4) + 'px'; el.scrollTop = el.scrollHeight; }
function setIa(v) { $('#ia').value = v; growIa(); }
$('#ia').addEventListener('input', growIa);
$('#ia').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#iaForm').requestSubmit(); } });
addEventListener('resize', growIa);

/* ---------- alertes dans l'appli ouverte ---------- */
let actx = null;
addEventListener('pointerdown', () => { if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { } } else if (actx.state === 'suspended') actx.resume().catch(() => { }); }, { passive: true });
function beep() { if (!actx) return; try { const t = actx.currentTime;[0, .35, .7].forEach(o => { const g = actx.createGain(), os = actx.createOscillator(); os.frequency.value = 880; os.type = 'sine'; g.gain.setValueAtTime(.0001, t + o); g.gain.exponentialRampToValueAtTime(.3, t + o + .02); g.gain.exponentialRampToValueAtTime(.0001, t + o + .25); os.connect(g).connect(actx.destination); os.start(t + o); os.stop(t + o + .3); }); } catch (e) { } try { navigator.vibrate && navigator.vibrate([300, 150, 300]); } catch (e) { } }
const queue = []; let shown = null; const baseTitle = document.title;
const alertKey = e => e.id + '@' + e.date + e.heure + '/' + (e.alerte || e.rappel);
/* tout ce qui doit sonner : tâches (avec leur avance) et notes avec un rappel */
function remItems() {
  const out = [];
  for (const e of list()) if (hasAl(e)) out.push({ key: alertKey(e), id: e.id, s: start(e).getTime(), trig: trigOf(e) });
  for (const n of nlist()) if (n.rDate) { const s = nStart(n).getTime(); out.push({ key: noteKey(n), id: n.id, s, trig: s }); }
  return out;
}
function check() {
  const now = Date.now(), items = remItems(), live = new Set(items.map(r => r.key));
  // réglée sur un autre appareil (faite, supprimée, déplacée) : l'alerte se ferme ici aussi
  for (let i = queue.length - 1; i >= 0; i--) if (!live.has(queue[i].key)) queue.splice(i, 1);
  if (shown && !live.has(shown.key)) closeAlert();
  for (const { key, id, s, trig } of items) {
    if (snooze[key]) { if (now >= snooze[key]) { delete snooze[key]; lsSet(LSSN, snooze); queue.push({ key, id }); } continue; }
    if (now >= trig && now < Math.max(s, trig) + 2 * 3600000 && !seen.has(key) && !queue.some(q => q.key === key) && (!shown || shown.key !== key)) { seen.add(key); queue.push({ key, id }); }
  }
  lsSet(LSSEEN, [...seen].slice(-300));
  if (!shown && queue.length) showAlert(queue.shift());
  renderNext();
}
function showAlert(q) {
  const note = isNoteKey(q.key), it = note ? notes.get(q.id) : events.get(q.id);
  if (!it || (note && !it.rDate)) { shown = null; if (queue.length) showAlert(queue.shift()); return; }
  const what = note ? nTitle(it) : it.titre, when = note ? nWhen(it) : rel({ ...it });
  const meta = note ? nExcerpt(it) : [it.qui ? 'Pour ' + it.qui : '', it.note].filter(Boolean).join(' · ');
  shown = q; $('#aTitle').textContent = note ? 'Rappel de note' : 'Rappel';
  $('#aWhat').textContent = what; $('#aWhen').textContent = when; $('#aMeta').textContent = meta;
  $('#alertOv').classList.add('show'); document.title = 'Rappel : ' + what; beep(); $('#aOk').focus();
  if (DESK) DESK.remind({ title: what, body: [when, meta].filter(Boolean).join(' · '), date: note ? 'note:' + q.id : it.date, key: q.key, id: q.id, kind: note ? 'RAPPEL DE NOTE' : '' });
}
/* « C'est fait » : la tâche est cochée, ou le rappel de la note est retiré (sur tous les appareils) */
function doneItem(key, id) {
  if (isNoteKey(key)) { const n = notes.get(id); if (n && n.rDate) putN(id, { ...n, rDate: '', rHeure: '' }); return; }
  const e = events.get(id); if (e && !e.fait) put(id, { ...e, fait: true });
}
function closeAlert() { if (DESK && shown) DESK.closeReminder(shown.key); $('#alertOv').classList.remove('show'); document.title = baseTitle; shown = null; if (queue.length) setTimeout(() => showAlert(queue.shift()), 400); }
$('#aOk').onclick = closeAlert;
$('#aDone').onclick = () => { doneItem(shown.key, shown.id); closeAlert(); };
$('#aSnooze').onclick = () => { snooze[shown.key] = Date.now() + 600000; lsSet(LSSN, snooze); scheduleSoon(); closeAlert(); };
setInterval(check, 20000);
/* boutons de la fenêtre de rappel du PC */
function alertAction(action, key, id) {
  if (shown && shown.key === key) { const b = { done: '#aDone', snooze: '#aSnooze', ok: '#aOk' }[action]; if (b) $(b).click(); return; }
  if (action === 'done') doneItem(key, id);
  if (action === 'snooze') { snooze[key] = Date.now() + 600000; lsSet(LSSN, snooze); }
}

/* ---------- rappels Android (notifications programmées) ---------- */
const TEST_ID = 2000000001;
/* canal Android des rappels : importance haute = son + bandeau qui s'affiche en haut de l'écran.
   Nouveau nom de canal pour repartir des réglages par défaut (l'ancien « rappels » est supprimé). */
const CH = 'rappels-popup';
let popOK = true;
let notifOK = false, exactOK = true;
const notifId = s => { let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (Math.abs(h) % 2000000000) + 1; };
function whenText(e) {
  if (!e.heure) return cap1(fDay(e.date)) + ', toute la journée';
  const r = e.alerte ? Math.round((start(e) - alAt(e)) / 60000) : +e.rappel, at = 'à ' + hh(e.heure);
  if (r < 0) return cap1(fDay(e.date)) + ' ' + at;
  if (r === 0) return 'Maintenant, ' + at;
  if (r < 60) return 'Dans ' + r + ' min, ' + at;
  if (r < 1440 && r % 60 === 0) return 'Dans ' + r / 60 + ' h, ' + at;
  if (r < 1440 && Number.isInteger(r)) return 'Dans ' + Math.floor(r / 60) + ' h ' + pad(r % 60) + ', ' + at;
  if (r === 1440) return 'Demain ' + at;
  return cap1(fDay(e.date)) + ' ' + at;
}
let schTimer = null, scheduling = Promise.resolve();
function scheduleSoon() { if (!NATIVE) return; clearTimeout(schTimer); schTimer = setTimeout(() => { scheduling = scheduling.then(doSchedule).catch(() => { }); }, 800); }
async function doSchedule() {
  if (!notifOK) return;
  const pend = await LocalNotifications.getPending();
  const old = pend.notifications.filter(n => n.id !== TEST_ID).map(n => ({ id: n.id }));
  if (old.length) await LocalNotifications.cancel({ notifications: old });
  const now = Date.now(), items = [];
  for (const e of list()) {
    if (!hasAl(e)) continue;
    const trig = trigOf(e);
    if (trig > now + 3000) items.push({ e, trig, key: alertKey(e), nid: notifId(alertKey(e)) });
  }
  for (const n of nlist()) {
    if (!n.rDate) continue;
    const trig = nStart(n).getTime();
    if (trig > now + 3000) items.push({ n, trig, key: noteKey(n), nid: notifId(noteKey(n)) });
  }
  for (const key in snooze) {
    if (!(snooze[key] > now + 3000)) continue;
    const note = isNoteKey(key), id = (note ? key.slice(2) : key).split('@')[0];
    if (note) { const n = notes.get(id); if (n && n.rDate) items.push({ n: { id, ...n }, trig: snooze[key], key, nid: notifId('rappel+' + key) }); }
    else { const e = events.get(id); if (e && !e.fait) items.push({ e: { id, ...e }, trig: snooze[key], key, nid: notifId('rappel+' + key) }); }
  }
  items.sort((a, b) => a.trig - b.trig);
  const batch = items.slice(0, 60).map(({ e, n, trig, key, nid }) => {
    if (n) {
      const body = nWhenText(n);
      return {
        id: nid, title: nTitle(n), body, largeBody: [body, nExcerpt(n)].filter(Boolean).join('\n'),
        schedule: { at: new Date(trig), allowWhileIdle: true }, channelId: CH, foreground: true, autoCancel: true,
        isExactNotification: exactOK, extra: { id: n.id, note: true, key },
      };
    }
    const body = [whenText(e), e.qui ? 'Pour ' + e.qui : ''].filter(Boolean).join(' · ');
    return {
      id: nid, title: e.titre, body, largeBody: [body, e.note].filter(Boolean).join('\n'),
      schedule: { at: new Date(trig), allowWhileIdle: true }, channelId: CH, foreground: true, autoCancel: true,
      isExactNotification: exactOK, extra: { id: e.id, date: e.date, key },
    };
  });
  if (batch.length) await LocalNotifications.schedule({ notifications: batch });
}
async function updateAlertState() {
  if (DESK) {
    $('#alOn').hidden = true; $('#alTest').hidden = false; $('#upChk').hidden = false;
    try { const i = await DESK.info(); $('#alBootL').hidden = !i.canBoot; $('#alBoot').checked = !!i.boot; } catch (e) { }
    $('#alState').className = 'state'; $('#alState').textContent = '';
    return;
  }
  if (!NATIVE) { $('#alState').textContent = ''; $('#alOn').hidden = true; $('#alTest').hidden = true; return; }
  try { const p = await LocalNotifications.checkPermissions(); notifOK = p.display === 'granted'; } catch (e) { }
  try { const x = await LocalNotifications.checkExactNotificationSetting(); exactOK = x.exact_alarm === 'granted'; } catch (e) { exactOK = true; }
  try { const c = (await LocalNotifications.listChannels()).channels.find(x => x.id === CH); popOK = !c || c.importance >= 4; } catch (e) { popOK = true; }
  $('#alPop').hidden = !notifOK; $('#alPopNote').hidden = !notifOK;
  let batOK = true;
  if (syncCfg) { try { batOK = (await AgendaNative.batteryStatus()).unrestricted; } catch (e) { } }
  $('#alBat').hidden = batOK; $('#alBatNote').hidden = batOK;
  const st = $('#alState');
  st.className = 'state ' + (notifOK ? 'ok' : 'ko');
  st.textContent = !notifOK ? 'Les alertes sont désactivées.' : !popOK ? "Les alertes sonnent mais ne s'affichent pas en haut de l'écran : touche « Réglages d'affichage » et choisis « Urgent » / « Afficher en pop-up »." : exactOK ? 'Les alertes sont activées.' : "Activées, mais l'heure peut être approximative : autorise les « alarmes et rappels ».";
  if (notifOK && !popOK) st.className = 'state ko';
  $('#alOn').hidden = notifOK && exactOK;
  $('#alOn').textContent = notifOK ? 'Autoriser les alarmes et rappels' : 'Activer les alertes';
  $('#alTest').hidden = !notifOK;
  refreshStat();
}
function refreshStat() {
  const n = Object.keys(outbox).length + phOut.length;
  if (syncCfg) {
    if (syncErr === 'permission-denied') return setStat('off', 'Agenda partagé : accès refusé (règles Firestore)');
    if (syncErr === 'config') return setStat('off', 'Agenda partagé : configuration invalide');
    if (rulesOpen) return setStat('off', 'Synchronisé, mais base non protégée : règles Firestore à publier');
    if (n) return setStat('off', n + ' modification' + (n > 1 ? 's' : '') + " en attente d'envoi (gardée" + (n > 1 ? 's' : '') + ' sur cet appareil)');
    if (!synced) return setStat('', "Connexion à l'agenda partagé…");
  }
  if (NATIVE && !notifOK) return setStat('off', 'Alertes désactivées : touche la roue');
  setStat('on', syncCfg ? "Synchronisé avec l'équipe" : 'Tout est enregistré');
}
async function enableAlerts() {
  if (!NATIVE) return;
  if (!notifOK) {
    let p = await LocalNotifications.requestPermissions().catch(() => ({ display: 'denied' }));
    if (p.display !== 'granted') { try { await AgendaNative.openNotificationSettings(); } catch (e) { } toast('Autorise les notifications pour « Agenda équipe », puis reviens dans l\'appli.'); }
  } else if (!exactOK) { try { await LocalNotifications.changeExactNotificationSetting(); } catch (e) { } }
  await updateAlertState(); scheduleSoon();
}
async function initNotifs() {
  if (!NATIVE) return;
  try { await LocalNotifications.createChannel({ id: CH, name: "Rappels de l'agenda", description: "Alertes des tâches et rendez-vous, affichées en haut de l'écran", importance: 4, visibility: 1, sound: 'rappel.wav', vibration: true, lights: true, lightColor: '#e0115f' }); } catch (e) { }
  try { await LocalNotifications.deleteChannel({ id: 'rappels' }); } catch (e) { }
  try {
    const p = await LocalNotifications.checkPermissions();
    if (p.display === 'prompt' || p.display === 'prompt-with-rationale') await LocalNotifications.requestPermissions();
  } catch (e) { }
  LocalNotifications.addListener('localNotificationActionPerformed', a => {
    const x = a.notification && a.notification.extra;
    if (x && x.note && x.id) openNote(x.id);
    else if (x && x.date) { showTab('agenda'); goTo(x.date); }
    // alerte vue : elle ne s'affiche pas une deuxième fois dans l'appli
    const k = x && (x.key || (x.id && events.get(x.id) && alertKey({ id: x.id, ...events.get(x.id) })));
    if (k) { seen.add(k); lsSet(LSSEEN, [...seen].slice(-300)); }
  });
  await updateAlertState();
  scheduleSoon();
}
$('#alOn').onclick = enableAlerts;
$('#alPop').onclick = async () => { try { await AgendaNative.openChannelSettings({ channelId: CH }); } catch (e) { try { await AgendaNative.openNotificationSettings(); } catch (e2) { } } };
$('#alBat').onclick = async () => { try { await AgendaNative.openBatterySettings(); } catch (e) { toast("Ouvre les réglages de l'appli > Batterie et choisis « Sans restriction »."); } };
$('#alBoot').onchange = async () => { if (!DESK) return; try { $('#alBoot').checked = await DESK.setBoot($('#alBoot').checked); } catch (e) { } };
$('#upChk').onclick = () => { if (DESK) { DESK.checkUpdates(); toast('Recherche de mise à jour… une notification indiquera le résultat.'); } };
$('#alTest').onclick = async () => {
  if (DESK) { DESK.remind({ test: true, title: "Test d'alerte", body: "Les rappels s'afficheront ainsi en bas à droite de l'écran, avec un bip." }); beep(); return; }
  try {
    await LocalNotifications.schedule({ notifications: [{ id: TEST_ID, title: 'Test d\'alerte', body: 'Les rappels de l\'agenda fonctionnent sur ce téléphone.', schedule: { at: new Date(Date.now() + 5000), allowWhileIdle: true }, channelId: CH, foreground: true, isExactNotification: exactOK }] });
    toast("Alerte de test dans 5 secondes : reviens à l'écran d'accueil, elle doit s'afficher en haut de l'écran.");
  } catch (e) { toast("Impossible de programmer l'alerte de test."); }
};

/* ---------- fichiers et calendrier du téléphone ---------- */
const fileName = s => (s || 'agenda').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 50) || 'agenda';
function icsEsc(s) { return String(s).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, m => '\\' + m); }
function ics(arr) {
  const st = d => d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + 'T' + pad(d.getHours()) + pad(d.getMinutes()) + '00';
  const now = new Date(); const stamp = now.getUTCFullYear() + pad(now.getUTCMonth() + 1) + pad(now.getUTCDate()) + 'T' + pad(now.getUTCHours()) + pad(now.getUTCMinutes()) + '00Z';
  let s = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Agenda equipe//FR\r\nCALSCALE:GREGORIAN\r\n';
  for (const e of arr) {
    s += 'BEGIN:VEVENT\r\nUID:' + e.id + '@agenda-equipe\r\nDTSTAMP:' + stamp + '\r\n';
    if (e.heure) { const a = start(e), b = new Date(a.getTime() + 3600000); s += 'DTSTART:' + st(a) + '\r\nDTEND:' + st(b) + '\r\n'; }
    else { const a = pYmd(e.date), b = addD(a, 1); s += 'DTSTART;VALUE=DATE:' + ymd(a).replace(/-/g, '') + '\r\nDTEND;VALUE=DATE:' + ymd(b).replace(/-/g, '') + '\r\n'; }
    s += 'SUMMARY:' + icsEsc(e.titre) + '\r\n';
    const desc = [e.qui ? 'Pour ' + e.qui : '', e.note].filter(Boolean).join(' - '); if (desc) s += 'DESCRIPTION:' + icsEsc(desc) + '\r\n';
    if (e.alerte || e.rappel >= 0) { const m = Math.round((trigOf(e) - (e.heure ? start(e) : pYmd(e.date))) / 60000); s += 'BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:' + icsEsc(e.titre) + '\r\nTRIGGER:' + (m < 0 ? '-PT' + -m : 'PT' + m) + 'M\r\nEND:VALARM\r\n'; }
    s += 'END:VEVENT\r\n';
  }
  return s + 'END:VCALENDAR\r\n';
}
async function shareFile(name, data, mime) {
  if (!NATIVE) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type: mime })); a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000); toast('Fichier prêt : ' + name); return;
  }
  try {
    const w = await Filesystem.writeFile({ path: name, data, directory: Directory.Cache, encoding: Encoding.UTF8 });
    await Share.share({ title: name, files: [w.uri], dialogTitle: 'Enregistrer ou envoyer ' + name });
  } catch (e) {
    if (e && /cancel/i.test(String(e.message || e))) return;
    toast("Impossible de préparer le fichier (" + (e && e.message || 'erreur') + ').');
  }
}
async function toPhoneCalendar(e) {
  if (NATIVE) {
    let begin, end; const allDay = !e.heure;
    if (allDay) { const [y, m, d] = e.date.split('-').map(Number); begin = Date.UTC(y, m - 1, d); end = begin + 864e5; }
    else { begin = start(e).getTime(); end = begin + 3600000; }
    try {
      await AgendaNative.addToCalendar({ title: e.titre, begin, end, allDay, description: [e.qui ? 'Pour ' + e.qui : '', e.note].filter(Boolean).join(' - ') });
      return;
    } catch (err) { /* pas d'appli calendrier : on passe par un fichier .ics */ }
  }
  shareFile(fileName(e.titre) + '.ics', ics([e]), 'text/calendar');
}

/* ---------- sauvegardes ---------- */
const bkAll = () => lsGet(LSBK) || {};
const bkData = () => JSON.stringify({ app: 'agenda-equipe', version: 2, at: Date.now(), events: list(), notes: nlist() });
function writeBackup(id) { const all = bkAll(); all[id] = { at: Date.now(), n: events.size, nn: notes.size, data: bkData() }; lsSet(LSBK, all); }
let bkDone = '';
function autoBackup() {
  const id = ymd(today()); if (!(events.size || notes.size) || bkDone === id) return; bkDone = id;
  const all = bkAll(); if (!all[id]) writeBackup(id);
  const lim = ymd(addD(today(), -15)); const after = bkAll(); let ch = false;
  for (const k of Object.keys(after)) if (k.slice(0, 10) < lim) { delete after[k]; ch = true; }
  if (ch) lsSet(LSBK, after);
}
function listBackups() {
  const docs = Object.entries(bkAll()).map(([id, d]) => ({ id, ...d })).sort((a, b) => b.at - a.at);
  $('#bkList').innerHTML = docs.length ? docs.map(d => `<div class="bk"><div><b>${esc(new Date(d.at).toLocaleString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }))}</b><small>${esc(d.n)} tâche${d.n > 1 ? 's' : ''}${d.nn != null ? ' · ' + esc(d.nn) + ' note' + (d.nn > 1 ? 's' : '') : ''}</small></div><button data-bk="${esc(d.id)}">Restaurer</button></div>`).join('') : '<div class="empty">Pas encore de copie. La première se fera dès la première tâche ou note.</div>';
}
async function restore(arr, label, narr) {
  if (!Array.isArray(arr)) { toast('Sauvegarde illisible.'); return false; }
  if (!await ask('Remplacer tout l\'agenda par la sauvegarde ' + label + ' (' + arr.length + ' tâche' + (arr.length > 1 ? 's' : '') + (Array.isArray(narr) ? ', ' + narr.length + ' note' + (narr.length > 1 ? 's' : '') : '') + ') ? Une sauvegarde de l\'état actuel est faite avant.', 'Restaurer')) return false;
  writeBackup(ymd(today()) + '_avant-restauration-' + pad(new Date().getHours()) + pad(new Date().getMinutes()));
  const oldE = new Set(events.keys()), oldN = new Set(notes.keys());
  events = new Map(); for (const e of arr) if (e && e.id) events.set(e.id, clean(e));
  if (Array.isArray(narr)) { notes = new Map(); for (const n of narr) if (n && n.id) notes.set(n.id, cleanN(n)); }
  if (nEdit && !notes.has(nEdit)) endNEdit();
  if (syncCfg) {
    for (const id of oldE) if (!events.has(id)) outbox['events/' + id] = null;
    if (Array.isArray(narr)) for (const id of oldN) if (!notes.has(id)) outbox['notes/' + id] = null;
    uploadAllLocal(); flushOut();
  }
  changed(); render(); refreshStat(); toast('Agenda restauré.'); listBackups(); return true;
}
$('#bkList').addEventListener('click', e => { const b = e.target.closest('[data-bk]'); if (!b) return; try { const d = JSON.parse(bkAll()[b.dataset.bk].data); restore(d.events, 'du ' + new Date(d.at).toLocaleString('fr-FR'), d.notes); } catch (err) { toast('Sauvegarde illisible.'); } });
$('#bkIcs').onclick = () => { const up = list().filter(e => !e.fait && start(e) >= today()); if (!up.length) { toast('Aucune tâche à venir à exporter.'); return; } shareFile('agenda-equipe-' + ymd(today()) + '.ics', ics(up), 'text/calendar'); };
const blobToDataURL = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
$('#bkExport').onclick = async () => {
  const photos = {}; let size = 0, skipped = false;
  for (const n of notes.values()) for (const p of n.photos) {
    if (photos[p]) continue;
    try { const b = await idb.get(p); if (!b) continue; size += b.size; if (size > 30e6) { skipped = true; continue; } photos[p] = await blobToDataURL(b); } catch (e) { }
  }
  const data = JSON.stringify({ app: 'agenda-equipe', version: 2, at: Date.now(), events: list(), notes: nlist(), photos });
  await shareFile('sauvegarde-agenda-' + ymd(today()) + '.json', data, 'application/json');
  if (skipped) toast('Trop de photos : certaines ne sont pas dans le fichier.');
};
$('#bkImport').onclick = () => $('#bkFile').click();
$('#bkFile').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  let d; try { d = JSON.parse(await f.text()); } catch (err) { toast("Ce fichier n'est pas une sauvegarde de l'agenda."); return; }
  if (!d || d.app !== 'agenda-equipe' || !Array.isArray(d.events)) { toast("Ce fichier n'est pas une sauvegarde de l'agenda."); return; }
  if (d.photos && typeof d.photos === 'object') {
    for (const [id, url] of Object.entries(d.photos)) {
      if (typeof url !== 'string' || !/^data:image\//.test(url) || /[\s"'<>\\]/.test(id)) continue;
      try { await idb.put(id, await (await fetch(url)).blob()); } catch (err) { }
    }
  }
  restore(d.events, 'du fichier (' + new Date(d.at || Date.now()).toLocaleString('fr-FR') + ')', d.notes);
});

/* ---------- réglages ---------- */
async function openSettings() { listBackups(); showSyncState(); showAiState(); $('#syErr').textContent = ''; $('#bkOv').classList.add('show'); await updateAlertState(); }
$('#syCreateB').onclick = () => { $('#syCreate').hidden = false; $('#syJoin').hidden = true; $('#syErr').textContent = ''; $('#syCreateGo').focus(); };
$('#syJoinB').onclick = () => { $('#syJoin').hidden = false; $('#syCreate').hidden = true; $('#syErr').textContent = ''; $('#syInv').focus(); };
$('#syCreateGo').onclick = createTeam;
$('#syJoinGo').onclick = joinTeam;
$('#syInvite').onclick = shareInvitation;
$('#syStop').onclick = stopSync;
$('#syName').addEventListener('input', () => { me = $('#syName').value.trim().slice(0, 40) || null; lsSet(LSNAME, me); });
$('#setBtn').onclick = openSettings; $('#footSet').onclick = openSettings;
$('#bkClose').onclick = () => $('#bkOv').classList.remove('show');
function showAiState() {
  $('#aiKey').value = aiKey ? '••••••••' + aiKey.slice(-4) : '';
  $('#aiDel').hidden = !aiKey;
  $('#aiState').textContent = aiKey ? 'IA activée.' : 'IA non activée : lecture simple des phrases.';
  $('#goL').textContent = aiKey ? "Ajouter avec l'IA" : 'Ajouter';
}
$('#aiKey').addEventListener('focus', () => { if (aiKey && $('#aiKey').value.startsWith('••')) $('#aiKey').value = ''; });
$('#aiSave').onclick = async () => {
  const k = $('#aiKey').value.trim();
  if (!k || k.startsWith('••')) { $('#aiState').textContent = 'Colle la clé API dans le champ.'; return; }
  $('#aiState').textContent = 'Vérification de la clé…';
  const prev = aiKey; aiKey = k;
  try { await aiClient().models.retrieve('claude-opus-5-5'); lsSet(LSKEY, k); showAiState(); $('#aiState').textContent = 'Clé valide, IA activée.'; }
  catch (e) {
    aiKey = prev;
    $('#aiState').textContent = (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) ? 'Clé refusée. Vérifie-la sur console.anthropic.com.' : e instanceof Anthropic.APIConnectionError ? 'Pas de connexion internet, réessaie.' : 'Vérification impossible (' + (e && e.status || 'erreur') + ').';
  }
};
$('#aiDel').onclick = async () => { if (!await ask("Retirer la clé API ? L'appli utilisera la lecture simple.", 'Retirer')) return; aiKey = ''; lsSet(LSKEY, ''); showAiState(); };

$('#edOv').addEventListener('click', e => { if (e.target.id === 'edOv') endEdit(); });
for (const o of ['#bkOv', '#cfOv']) $(o).addEventListener('click', e => { if (e.target.id === o.slice(1)) $(o).classList.remove('show'); });
function closeTop() {
  if ($('#lbOv').classList.contains('show')) { closeLb(); return true; }
  if ($('#cfOv').classList.contains('show')) { $('#cfNo').click(); return true; }
  if (cpRes) { cpEnd({ action: 'skip' }); return true; }
  if (shown) { closeAlert(); return true; }
  if ($('#edOv').classList.contains('show')) { endEdit(); return true; }
  if ($('#bkOv').classList.contains('show')) { $('#bkOv').classList.remove('show'); return true; }
  return false;
}
addEventListener('keydown', e => {
  if ($('#lbOv').classList.contains('show')) { if (e.key === 'ArrowLeft') { lbI--; showLb(); } if (e.key === 'ArrowRight') { lbI++; showLb(); } }
  if (e.key === 'Escape') closeTop();
});

/* ---------- enregistrement en quittant ---------- */
function flushAll() { if (nTimer) nFlush(); if (dTimer) saveDraft(); keepLocal(); }
addEventListener('pagehide', flushAll);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAll(); });

/* ---------- démarrage ---------- */
function setStat(kind, txt) { $('#dot').className = 'dot ' + kind; $('#stat').textContent = txt; }
function platformTexts() {
  if (NATIVE) return;
  if (DESK) {
    $('#alNote').textContent = "Les rappels s'affichent sur cet ordinateur tant que l'agenda est ouvert (il reste près de l'horloge quand on ferme la fenêtre). L'icône calendrier d'une tâche l'exporte vers Outlook ou un autre calendrier.";
    $('#alTxt').textContent = "Les rappels s'affichent dans un petit message en bas à droite de l'écran, par-dessus les autres fenêtres, avec un bip, tant que l'agenda tourne : fermer la fenêtre le laisse dans la zone de notification, près de l'horloge.";
  } else {
    $('#alNote').textContent = "Les rappels s'affichent tant que l'agenda est ouvert dans ce navigateur.";
    $('#alTxt').textContent = "Les rappels s'affichent tant que l'agenda est ouvert.";
  }
  // pas d'appareil photo sur ordinateur : un seul bouton pour choisir des images
  $('#phCamB').hidden = true;
  $('#phGalB').lastChild.textContent = 'Ajouter des photos';
}
async function boot() {
  platformTexts();
  await restoreMirror();
  loadLocal();
  syncCfg = lsGet(LSSYNC); outbox = lsGet(LSOUT) || {}; phOut = lsGet(LSPHOUT) || []; me = lsGet(LSNAME) || me;
  aiKey = lsGet(LSKEY) || '';
  showAiState();
  render(); check();
  $('#fD').value = sel;
  { const d = lsGet(LSDR); if (d) { if (d.ia) setIa(d.ia); if (d.editId && events.has(d.editId)) { startEdit(d.editId); for (const f of FIELDS) if (d[f] != null && d[f] !== '') $('#' + f).value = d[f]; fDprev = $('#fD').value; alertUi(); } } }
  autoBackup();
  for (const k in outbox) { const [c, id] = k.split('/'); const M = c === 'events' ? events : c === 'notes' ? notes : null; if (M) outbox[k] === null ? M.delete(id) : M.set(id, c === 'events' ? clean(outbox[k]) : cleanN(outbox[k])); }
  if (syncCfg) { render(); startSync(); }
  refreshStat();
  addEventListener('online', flushOut);
  setInterval(() => { if (Object.keys(outbox).length || phOut.length) flushOut(); }, 30000);
  setTimeout(cleanPhotos, 4000);
  if (DESK) {
    try { actx = new AudioContext(); } catch (e) { }
    DESK.onOpen(d => { if (/^note:/.test(d)) { openNote(d.slice(5)); return; } showTab('agenda'); if (/^\d{4}-\d{2}-\d{2}$/.test(d)) goTo(d); });
    DESK.onAction(a => { if (a && a.key) alertAction(a.action, a.key, a.id); });
    try { const i = await DESK.info(); $('#appVer').textContent = 'Agenda équipe – version ' + i.version + ' (ordinateur)'; } catch (e) { }
  }
  if (!NATIVE) return;
  try { await SystemBars.setStyle({ style: SystemBarsStyle.Dark, bar: SystemBarType.StatusBar }); await SystemBars.setStyle({ style: SystemBarsStyle.Default, bar: SystemBarType.NavigationBar }); } catch (e) { }
  try { const i = await App.getInfo(); $('#appVer').textContent = 'Agenda équipe – version ' + i.version + ' (' + i.build + ')'; } catch (e) { }
  App.addListener('backButton', () => { if (closeTop()) return; if (!$('#noView').hidden) { showTab('agenda'); return; } App.minimizeApp(); });
  App.addListener('pause', flushAll);
  App.addListener('resume', () => { render(); check(); flushOut(); updateAlertState().then(scheduleSoon); });
  bgSync(syncCfg, false);
  await initNotifs();
}
boot();
