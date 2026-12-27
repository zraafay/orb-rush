// Orb Rush — app controller: screens, lobby, HUD, results, reconnection.

import { sfx } from './audio.js';
import { Net } from './net.js';
import { Input } from './input.js';
import { Renderer } from './renderer.js';

const $ = (id) => document.getElementById(id);

const PREFS_KEY = 'orb-rush-prefs-v1';
const SESSION_KEY = 'orb-rush-session-v1';

function loadJSON(storage, key, fallback) {
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (e) { return fallback; }
}
function saveJSON(storage, key, val) {
  try {
    if (val === null) storage.removeItem(key); else storage.setItem(key, JSON.stringify(val));
  } catch (e) { /* private mode etc. */ }
}

const prefs = Object.assign({ name: '', sound: true, volume: 0.6 }, loadJSON(localStorage, PREFS_KEY, {}));
let session = loadJSON(localStorage, SESSION_KEY, null); // { token, name, host, port }

const net = new Net();
const input = new Input($('game-canvas'));
const renderer = new Renderer($('game-canvas'), input);

const app = {
  screen: 'menu',
  info: null,
  me: null,
  lobby: null,
  map: null,
  results: null,
  joined: false,
  paused: false,
  ended: false,
  reconnecting: false,
  reconnectTimer: null,
  hostAddr: '',
  portAddr: 0,
  pendingResume: false,
  hudPlayers: new Map(),
  lastHudSig: '',
  lastTimeStr: '',
  lastState: null,
  ping: 0,
};

// ------------------------------------------------------------------ helpers

function savePrefs() { saveJSON(localStorage, PREFS_KEY, prefs); }

function fmtTime(sec) {
  const t = Math.max(0, Math.ceil(sec));
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
}

function toast(text) {
  const box = $('toasts');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  box.appendChild(el);
  while (box.children.length > 4) box.firstChild.remove();
  setTimeout(() => el.classList.add('out'), 2600);
  setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 3100);
}

function show(name) {
  app.screen = name;
  for (const el of document.querySelectorAll('.screen')) el.classList.remove('active');
  const scr = $('scr-' + name);
  if (scr) scr.classList.add('active');
}

function showError(msg) {
  sfx.error();
  if (app.reconnecting) {
    $('reconnect-text').textContent = msg;
    return;
  }
  const box = document.querySelector('#scr-' + app.screen + ' .error');
  if (box) {
    box.textContent = msg;
    box.classList.remove('hidden');
  } else {
    toast(msg);
  }
}

function hideError(screenName) {
  const box = document.querySelector('#scr-' + screenName + ' .error');
  if (box) box.classList.add('hidden');
}

function isHost() {
  return !!(app.lobby && app.me && app.lobby.hostId === app.me.id);
}

function primaryUrl() {
  const info = app.info;
  if (info && info.addresses && info.addresses.length) return info.addresses[0].url;
  const port = (info && info.port) || location.port || '3000';
  return 'http://' + location.hostname + ':' + port;
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      toast('Address copied');
      return;
    }
  } catch (e) { /* use fallback */ }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '0';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try { ta.setSelectionRange(0, text.length); } catch (e) { /* ignore */ }
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  document.body.removeChild(ta);
  toast(ok ? 'Address copied' : 'Could not copy. Select the address and copy it by hand.');
}

// -------------------------------------------------------------- server info

async function loadInfo() {
  try {
    const res = await fetch('/api/info', { cache: 'no-store' });
    if (res.ok) app.info = await res.json();
  } catch (e) { /* keep old info */ }
  updateServerInfo();
}

function updateServerInfo() {
  const info = app.info;
  const line = $('menu-server-line');
  if (info) {
    line.textContent = 'Local server ready · Share ' + primaryUrl() + (info.hostOpen ? ' · a lobby is open now' : '');
  } else {
    line.textContent = 'Local server: not detected';
  }
  const url = primaryUrl();
  $('host-url').textContent = url;
  $('host-port').textContent = String((info && info.port) || location.port || 3000);
  const alts = $('host-alts');
  alts.textContent = '';
  if (info && info.addresses && info.addresses.length > 1) {
    const t = document.createElement('div');
    t.textContent = 'Other addresses on this PC (use one of these if the main one fails):';
    alts.appendChild(t);
    for (let i = 1; i < info.addresses.length; i++) {
      const a = info.addresses[i];
      const d = document.createElement('div');
      d.textContent = a.url + '  (' + a.iface + ')';
      alts.appendChild(d);
    }
  }
  const lu = $('lobby-url');
  if (lu) lu.textContent = url;
}

// ------------------------------------------------------------------ screens

function resetHostBtn() {
  const b = $('host-create');
  b.disabled = false;
  b.textContent = 'Create Lobby';
}
function resetJoinBtn() {
  const b = $('join-connect');
  b.disabled = false;
  b.textContent = 'Connect';
}
function hideJoinStatus() { $('join-status').classList.add('hidden'); }
function setJoinStatus(text) {
  $('join-status-text').textContent = text;
  $('join-status').classList.remove('hidden');
}

function openHost() {
  hideError('host');
  resetHostBtn();
  updateServerInfo();
  show('host');
  const n = $('host-name');
  if (!n.value) n.value = prefs.name;
}

function openJoin() {
  hideError('join');
  hideJoinStatus();
  resetJoinBtn();
  const ip = $('join-ip');
  const port = $('join-port');
  if (!ip.value) ip.value = location.hostname || '';
  if (!port.value) port.value = String((app.info && app.info.port) || location.port || 3000);
  show('join');
  const n = $('join-name');
  if (!n.value) n.value = prefs.name;
}

function openSettings() {
  $('set-name').value = prefs.name;
  $('set-sound').checked = prefs.sound;
  $('set-sound-label').textContent = prefs.sound ? 'On' : 'Off';
  $('set-volume').value = String(Math.round(prefs.volume * 100));
  show('settings');
}

function goMenu() {
  hideError('host');
  hideError('join');
  updateServerInfo();
  show('menu');
}

// ------------------------------------------------------------ host and join

async function createLobby() {
  hideError('host');
  const name = $('host-name').value.trim();
  if (!name) { showError('Enter your name first.'); return; }
  prefs.name = name;
  savePrefs();
  const btn = $('host-create');
  btn.disabled = true;
  btn.textContent = 'Creating lobby…';
  const host = location.hostname || 'localhost';
  const port = Number(location.port || (app.info && app.info.port) || 3000);
  try {
    app.hostAddr = host;
    app.portAddr = port;
    app.pendingResume = false;
    await net.connect(host, port);
    net.send({ type: 'host', name });
  } catch (e) {
    resetHostBtn();
    showError(e.message);
  }
}

function normalizeJoinInput() {
  let ip = $('join-ip').value.trim();
  let portRaw = $('join-port').value.trim();
  // accept a full address like http://192.168.1.105:3000
  ip = ip.replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '');
  const m = ip.match(/^(.+):(\d+)$/);
  if (m) { ip = m[1]; portRaw = m[2]; $('join-port').value = m[2]; }
  $('join-ip').value = ip;
  return { ip, portRaw, port: Number(portRaw) };
}

async function connectJoin() {
  hideError('join');
  const name = $('join-name').value.trim();
  const { ip, portRaw, port } = normalizeJoinInput();
  if (!name) { showError('Enter your name first.'); return; }
  if (!ip || !/^[A-Za-z0-9.\-]+$/.test(ip)) { showError('Enter the host IP address, for example 192.168.1.105.'); return; }
  if (!Number.isInteger(port) || port < 1 || port > 65535) { showError('Enter a valid port, for example 3000.'); return; }
  prefs.name = name;
  prefs.lastHost = ip;
  prefs.lastPort = portRaw;
  savePrefs();
  const btn = $('join-connect');
  btn.disabled = true;
  btn.textContent = 'Connecting…';
  setJoinStatus('Connecting to ' + ip + ':' + port + '…');
  app.hostAddr = ip;
  app.portAddr = port;
  try {
    await net.connect(ip, port);
    const resume = !!(session && session.token && session.host === ip && session.port === port);
    app.pendingResume = resume;
    setJoinStatus(resume ? 'Rejoining your previous session…' : 'Connected. Joining the lobby…');
    net.send(resume ? { type: 'join', name, token: session.token } : { type: 'join', name });
  } catch (e) {
    hideJoinStatus();
    resetJoinBtn();
    showError(e.message);
  }
}

// -------------------------------------------------------------- session flow

function onWelcome(m) {
  stopReconnect();
  app.pendingResume = false;
  hideJoinStatus();
  resetHostBtn();
  resetJoinBtn();
  app.me = m.you;
  app.lobby = m.lobby;
  app.joined = true;
  app.ended = false;
  app.paused = false;
  app.results = m.results || null;
  session = { token: m.you.token, name: m.you.name, host: app.hostAddr, port: app.portAddr };
  saveJSON(localStorage, SESSION_KEY, session);

  if (m.lobby.phase === 'playing' && m.game) {
    const map = m.lobby.maps.find((x) => x.id === m.game.mapId) || m.lobby.maps[0];
    app.map = map;
    enterGame({ mapId: map.id, settings: m.lobby.settings });
  } else if (m.lobby.phase === 'results' && m.results) {
    showResultsScreen();
  } else {
    showLobbyScreen();
  }
}

function onLobby(m) {
  app.lobby = m;
  if (app.me) app.me.host = (m.hostId === app.me.id);
  if (app.screen === 'lobby') {
    renderLobby();
  } else if (app.screen === 'results') {
    if (m.phase === 'lobby') showLobbyScreen();
    else renderResultsButtons();
  } else if (app.screen === 'game' && m.phase === 'lobby') {
    // safety net: back to lobby if the match was cancelled
    exitGameScreen();
    showLobbyScreen();
  }
}

function onGameStart(m) {
  hideError('lobby');
  const map = (app.lobby && app.lobby.maps.find((x) => x.id === m.mapId)) || app.map;
  if (!map) return;
  app.map = map;
  app.results = null;
  enterGame(m);
}

function enterGame(m, resumed) {
  hidePause();
  stopReconnect();
  app.ended = false;
  app.paused = false;
  app.results = null;
  app.lastState = null;
  let players = m.players;
  if (!players) {
    players = (app.lobby ? app.lobby.players : []).map((p) => ({ id: p.id, name: p.name, color: p.color }));
  }
  app.hudPlayers = new Map(players.map((p) => [p.id, p]));
  renderer.setMatch(app.map, players, app.me.id);
  app.lastHudSig = '';
  app.lastTimeStr = '';
  $('hud-scores').textContent = '';
  $('hud-time').textContent = fmtTime((m.settings && m.settings.duration) || 120);
  $('hud-phase').textContent = 'Get ready';
  $('hud-timer').classList.remove('low');
  show('game');
  input.allowPause = true;
  input.setEnabled(true);
  renderer.resize();
  renderer.start();
  void resumed;
}

function exitGameScreen() {
  input.setEnabled(false);
  input.allowPause = false;
  renderer.stop();
  hidePause();
}

function onState(m) {
  if (app.screen !== 'game' || !app.me) return;
  renderer.ingest(m);
  if (m.e && m.e.length) renderer.handleEvents(m.e);
  app.lastState = m;
  updateHud(m);
}

function onGameEnd(m) {
  app.results = m.results || [];
  app.ended = true;
  exitGameScreen();
  showResultsScreen();
  sfx.win();
}

function onNotice(m) {
  toast(m.text);
  if (m.kind === 'join' || m.kind === 'reconnect') sfx.join();
  else if (m.kind === 'leave' || m.kind === 'disconnect') sfx.leave();
  else sfx.click();
}

function onServerError(m) {
  if (m.code === 'UNKNOWN_SESSION' && app.pendingResume) {
    app.pendingResume = false;
    session = null;
    saveJSON(localStorage, SESSION_KEY, null);
    if (app.reconnecting) {
      stopReconnect();
      app.joined = false;
      app.me = null;
      app.lobby = null;
      net.disconnect();
      show('menu');
      updateServerInfo();
      toast('Your previous session has ended. Join again.');
      return;
    }
    if (app.screen === 'menu') {
      // silent auto-resume on page load found no matching session: stay on the menu
      net.disconnect();
      return;
    }
    // stale session on a manual join: try again as a fresh player
    net.send({ type: 'join', name: prefs.name });
    return;
  }
  if (app.screen === 'join') {
    hideJoinStatus();
    resetJoinBtn();
    showError(m.message);
    return;
  }
  if (app.screen === 'host') {
    resetHostBtn();
    showError(m.message);
    return;
  }
  showError(m.message);
}

function stopReconnect() {
  app.reconnecting = false;
  if (app.reconnectTimer) { clearTimeout(app.reconnectTimer); app.reconnectTimer = null; }
  $('reconnect').classList.add('hidden');
}

async function attemptReconnect() {
  if (!app.reconnecting || !session) return;
  try {
    await net.connect(session.host, session.port, 4000);
  } catch (e) {
    if (app.reconnecting) app.reconnectTimer = setTimeout(attemptReconnect, 1500);
    return;
  }
  if (!app.reconnecting) { net.disconnect(); return; }
  app.pendingResume = true;
  net.send({ type: 'join', name: session.name, token: session.token });
  app.reconnectTimer = setTimeout(() => {
    if (app.reconnecting) {
      net.disconnect();
      attemptReconnect();
    }
  }, 4000);
}

function onDisconnected(ev) {
  if (ev.manual || !app.joined) return;
  input.setEnabled(false);
  if (app.screen === 'game') renderer.stop();
  hidePause();
  if (ev.replaced) {
    // the same session was opened in another tab or device
    app.joined = false;
    app.me = null;
    app.lobby = null;
    stopReconnect();
    show('menu');
    updateServerInfo();
    toast('This game was opened on another tab or device. This window is now a spectator.');
    return;
  }
  if (!session) { leaveToMenu(false); return; }
  app.reconnecting = true;
  app.reconnectTimer = null;
  $('reconnect-text').textContent = 'Trying to reconnect to the host…';
  $('reconnect').classList.remove('hidden');
  clearTimeout(app.reconnectTimer);
  app.reconnectTimer = setTimeout(attemptReconnect, 250);
}

function leaveToMenu(notifyServer = true) {
  stopReconnect();
  if (notifyServer && app.joined && net.connected) {
    net.send({ type: 'leave' });
    setTimeout(() => net.disconnect(), 120);
  } else {
    net.disconnect();
  }
  app.joined = false;
  app.me = null;
  app.lobby = null;
  app.results = null;
  app.map = null;
  app.ended = false;
  app.paused = false;
  app.pendingResume = false;
  session = null;
  saveJSON(localStorage, SESSION_KEY, null);
  exitGameScreen();
  resetHostBtn();
  resetJoinBtn();
  hideJoinStatus();
  goMenu();
}

// -------------------------------------------------------------------- lobby

function drawMapPreview(map) {
  const cv = $('lobby-map-preview');
  const ctx = cv.getContext('2d');
  const W = cv.width;
  const H = cv.height;
  ctx.clearRect(0, 0, W, H);
  const s = Math.min((W - 8) / map.w, (H - 8) / map.h);
  const ox = (W - map.w * s) / 2;
  const oy = (H - map.h * s) / 2;
  ctx.fillStyle = '#0e1736';
  ctx.fillRect(ox, oy, map.w * s, map.h * s);
  ctx.strokeStyle = '#5b7cff';
  ctx.lineWidth = 2;
  ctx.strokeRect(ox, oy, map.w * s, map.h * s);
  ctx.fillStyle = '#2b3f86';
  ctx.strokeStyle = 'rgba(140,165,255,0.8)';
  ctx.lineWidth = 1;
  for (const o of map.obstacles) {
    ctx.fillRect(ox + o.x * s, oy + o.y * s, o.w * s, o.h * s);
    ctx.strokeRect(ox + o.x * s, oy + o.y * s, o.w * s, o.h * s);
  }
  // spawn ring dots
  const cx = map.w / 2;
  const cy = map.h / 2;
  const rx = map.w / 2 - 90;
  const ry = map.h / 2 - 80;
  const colors = ['#ff4d6d', '#4dc9ff', '#ffd23f', '#72f05a', '#b57bff', '#ff9b3d', '#ff6bd6', '#5b8cff'];
  for (let i = 0; i < 8; i++) {
    const a = -Math.PI / 2 + i * (Math.PI / 4);
    const x = cx + Math.cos(a) * rx;
    const y = cy + Math.sin(a) * ry;
    ctx.beginPath();
    ctx.fillStyle = colors[i];
    ctx.arc(ox + x * s, oy + y * s, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = '#4dd4ff';
  for (const [gx, gy] of [[500, 130], [280, 360], [720, 360], [500, 590]]) {
    ctx.beginPath();
    ctx.arc(ox + gx * s, oy + gy * s, 3, 0, Math.PI * 2);
    ctx.fill();
  }
}

const DURATION_LABELS = { 60: '60 seconds · Quick', 90: '90 seconds · Fast', 120: '2 minutes · Standard', 180: '3 minutes · Long' };

function showLobbyScreen() {
  hideError('lobby');
  show('lobby');
  renderLobby();
}

function renderLobby() {
  const L = app.lobby;
  if (!L || !app.me) return;
  const host = isHost();

  // player list
  const list = $('lobby-players');
  list.textContent = '';
  for (const p of L.players) {
    const row = document.createElement('div');
    row.className = 'player-row' + (p.id === app.me.id ? ' me' : '') + (p.connected ? '' : ' offline');
    const dot = document.createElement('span');
    dot.className = 'pdot';
    dot.style.background = p.color;
    dot.style.color = p.color;
    row.appendChild(dot);
    const nameEl = document.createElement('span');
    nameEl.className = 'pname';
    nameEl.textContent = p.name + (p.id === app.me.id ? ' (you)' : '');
    row.appendChild(nameEl);
    if (p.host) {
      const tag = document.createElement('span');
      tag.className = 'tag host-tag';
      tag.textContent = '👑 Host';
      row.appendChild(tag);
    }
    if (!p.connected) {
      const tag = document.createElement('span');
      tag.className = 'tag off-tag';
      tag.textContent = 'Offline';
      row.appendChild(tag);
    } else {
      const tag = document.createElement('span');
      tag.className = 'tag ' + (p.ready ? 'ready-tag' : 'wait-tag');
      tag.textContent = p.ready ? '✓ Ready' : 'Not ready';
      row.appendChild(tag);
    }
    list.appendChild(row);
  }
  if (L.players.length < L.maxPlayers) {
    const row = document.createElement('div');
    row.className = 'player-row offline';
    const nameEl = document.createElement('span');
    nameEl.className = 'pname';
    nameEl.textContent = 'Waiting for more players… (' + L.players.length + ' / ' + L.maxPlayers + ')';
    row.appendChild(nameEl);
    list.appendChild(row);
  }

  const connected = L.players.filter((p) => p.connected);
  $('lobby-count').textContent = connected.length + ' / ' + L.maxPlayers;

  // selects
  const mapSel = $('lobby-map');
  if (mapSel.options.length !== L.maps.length) {
    mapSel.textContent = '';
    for (const m of L.maps) {
      const o = document.createElement('option');
      o.value = m.id;
      o.textContent = m.name;
      mapSel.appendChild(o);
    }
  }
  mapSel.value = L.settings.map;
  mapSel.disabled = !host;

  const durSel = $('lobby-duration');
  if (durSel.options.length !== L.durations.length) {
    durSel.textContent = '';
    for (const d of L.durations) {
      const o = document.createElement('option');
      o.value = String(d);
      o.textContent = DURATION_LABELS[d] || (d + ' seconds');
      durSel.appendChild(o);
    }
  }
  durSel.value = String(L.settings.duration);
  durSel.disabled = !host;

  const map = L.maps.find((m) => m.id === L.settings.map) || L.maps[0];
  drawMapPreview(map);
  $('lobby-map-name').textContent = map.name;
  $('lobby-map-desc').textContent = map.desc;
  $('lobby-settings-hint').textContent = host ? 'Only you (the host) can change the arena and match length.' : 'The host picks the arena and the match length.';

  // buttons
  const meP = L.players.find((p) => p.id === app.me.id);
  const others = connected.filter((p) => p.id !== L.hostId);
  const notReady = others.filter((p) => !p.ready);

  const readyBtn = $('lobby-ready');
  readyBtn.classList.toggle('hidden', host);
  if (!host) {
    const myReady = !!(meP && meP.ready);
    readyBtn.textContent = myReady ? '✓ Ready — tap to cancel' : 'Ready';
    readyBtn.classList.toggle('btn-primary', !myReady);
    readyBtn.classList.toggle('btn-secondary', myReady);
  }

  const startBtn = $('lobby-start');
  startBtn.classList.toggle('hidden', !host);
  const canStart = connected.length >= L.minPlayers && notReady.length === 0;
  startBtn.disabled = !canStart;

  const waitNote = $('lobby-wait-note');
  if (host) {
    if (connected.length < L.minPlayers) waitNote.textContent = 'Waiting for players — at least ' + L.minPlayers + ' are needed to start.';
    else if (notReady.length) waitNote.textContent = 'Waiting for: ' + notReady.map((p) => p.name).join(', ');
    else waitNote.textContent = 'Everyone is ready. Start the match when you like!';
  } else {
    const myReady = !!(meP && meP.ready);
    if (connected.length < L.minPlayers) waitNote.textContent = 'Waiting for more players to join…';
    else if (!myReady) waitNote.textContent = 'Tap Ready when you are set.';
    else if (notReady.length) waitNote.textContent = 'Ready! Waiting for the other players and the host.';
    else waitNote.textContent = 'Everyone is ready. Waiting for the host to start the match…';
  }
  $('lobby-url').textContent = primaryUrl();
}

// ---------------------------------------------------------------------- HUD

function updateHud(state) {
  // scoreboard (sorted by score)
  const rows = state.p.slice().sort((a, b) => b[4] - a[4] || a[0].localeCompare(b[0]));
  let sig = '';
  for (const r of rows) sig += r[0].slice(0, 6) + ':' + r[4] + ',';
  if (sig !== app.lastHudSig) {
    app.lastHudSig = sig;
    const box = $('hud-scores');
    box.textContent = '';
    rows.forEach((r, i) => {
      const info = app.hudPlayers.get(r[0]) || { name: '?', color: '#ffffff' };
      const row = document.createElement('div');
      row.className = 'score-row' + (r[0] === app.me.id ? ' me' : '') + (i === 0 && r[4] > 0 ? ' lead' : '');
      const dot = document.createElement('span');
      dot.className = 'pdot';
      dot.style.background = info.color;
      const nm = document.createElement('span');
      nm.className = 'sname';
      nm.textContent = info.name;
      const sc = document.createElement('span');
      sc.className = 'sscore';
      sc.textContent = String(r[4]);
      row.appendChild(dot);
      row.appendChild(nm);
      row.appendChild(sc);
      box.appendChild(row);
    });
  }
  // timer
  const t = Math.max(0, Math.ceil(state.time));
  const str = fmtTime(t);
  if (str !== app.lastTimeStr) {
    app.lastTimeStr = str;
    $('hud-time').textContent = str;
    $('hud-timer').classList.toggle('low', state.phase === 'playing' && t <= 10);
  }
  let ph = '';
  if (state.phase === 'countdown') ph = 'Get ready';
  else if (state.phase === 'playing') ph = t <= 10 ? 'Last seconds!' : '';
  else ph = "Time's up";
  if ($('hud-phase').textContent !== ph) $('hud-phase').textContent = ph;
}

function hidePause() {
  app.paused = false;
  $('pause-menu').classList.add('hidden');
}

function setPaused(on) {
  if (app.screen !== 'game' || app.ended || app.reconnecting) return;
  app.paused = on;
  $('pause-menu').classList.toggle('hidden', !on);
  if (on) {
    input.setEnabled(false);
    net.send({ type: 'input', x: 0, y: 0, dash: false });
  } else {
    input.setEnabled(true);
  }
  $('pause-sound').textContent = 'Sound: ' + (prefs.sound ? 'On' : 'Off');
}

// ------------------------------------------------------------------ results

function showResultsScreen() {
  hidePause();
  show('results');
  renderResults();
}

function renderResults() {
  const res = app.results || [];
  const winners = res.filter((r) => r.rank === 1);
  let title;
  if (!winners.length) title = 'No winner';
  else if (winners.length === 1) title = winners[0].name + ' wins!';
  else title = winners.map((w) => w.name).join(' & ') + ' tie!';
  $('results-winner').textContent = title;

  const list = $('results-list');
  list.textContent = '';
  res.forEach((r, i) => {
    const li = document.createElement('li');
    li.className = 'res-row' + (app.me && r.id === app.me.id ? ' me' : '') + (r.rank === 1 ? ' first' : '');
    li.style.animationDelay = Math.min(i * 0.05, 0.4) + 's';
    const rank = document.createElement('span');
    rank.className = 'res-rank';
    rank.textContent = r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : '#' + r.rank;
    const dot = document.createElement('span');
    dot.className = 'pdot';
    dot.style.background = r.color;
    const name = document.createElement('span');
    name.className = 'res-name';
    name.textContent = r.name + (app.me && r.id === app.me.id ? ' (you)' : '');
    const score = document.createElement('span');
    score.className = 'res-score';
    score.textContent = r.score + (r.score === 1 ? ' gem' : ' gems');
    li.appendChild(rank);
    li.appendChild(dot);
    li.appendChild(name);
    li.appendChild(score);
    list.appendChild(li);
  });
  if (!res.length) {
    const li = document.createElement('li');
    li.className = 'res-row';
    li.textContent = 'No players were in this match.';
    list.appendChild(li);
  }
  renderResultsButtons();
}

function renderResultsButtons() {
  const host = isHost();
  $('results-again').classList.toggle('hidden', !host);
  $('results-lobby').classList.toggle('hidden', !host);
  $('results-wait').classList.toggle('hidden', host);
  $('results-leave').textContent = 'Leave';
}

// ---------------------------------------------------------------- net events

net.on('welcome', onWelcome);
net.on('lobby', onLobby);
net.on('game_start', onGameStart);
net.on('state', onState);
net.on('game_end', onGameEnd);
net.on('notice', onNotice);
net.on('error', onServerError);
net.on('pong', (m) => { app.ping = Math.max(0, Date.now() - m.t); });
net.on('_disconnected', onDisconnected);

// -------------------------------------------------------------- input pacing

setInterval(() => {
  if (app.screen !== 'game' || app.paused || app.ended || !app.joined) return;
  const mv = input.getMove();
  const dash = input.consumeDash();
  const x = Math.round(Math.max(-1, Math.min(1, mv.x)) * 100) / 100;
  const y = Math.round(Math.max(-1, Math.min(1, mv.y)) * 100) / 100;
  net.send({ type: 'input', x, y, dash });
}, 33);

setInterval(() => {
  if (net.connected) net.send({ type: 'ping', t: Date.now() });
}, 3000);

// -------------------------------------------------------------------- wiring

function syncName(value, srcEl) {
  prefs.name = value;
  savePrefs();
  for (const id of ['host-name', 'join-name', 'set-name']) {
    const el = $(id);
    if (el && el !== srcEl) el.value = value;
  }
}

function wire() {
  for (const el of document.querySelectorAll('[data-go]')) {
    el.addEventListener('click', () => {
      sfx.unlock();
      sfx.click();
      const target = el.getAttribute('data-go');
      if (target === 'host') openHost();
      else if (target === 'join') openJoin();
      else if (target === 'settings') openSettings();
      else if (target === 'howto') show('howto');
      else goMenu();
    });
  }

  for (const id of ['host-name', 'join-name', 'set-name']) {
    const el = $(id);
    el.value = prefs.name;
    el.addEventListener('input', () => syncName(el.value, el));
  }

  // settings
  $('set-sound').checked = prefs.sound;
  $('set-sound-label').textContent = prefs.sound ? 'On' : 'Off';
  $('set-volume').value = String(Math.round(prefs.volume * 100));
  sfx.setEnabled(prefs.sound);
  sfx.setVolume(prefs.volume);
  $('set-sound').addEventListener('change', (e) => {
    prefs.sound = e.target.checked;
    savePrefs();
    sfx.setEnabled(prefs.sound);
    $('set-sound-label').textContent = prefs.sound ? 'On' : 'Off';
    if (prefs.sound) { sfx.unlock(); sfx.click(); }
  });
  $('set-volume').addEventListener('input', (e) => {
    prefs.volume = Math.max(0, Math.min(1, Number(e.target.value) / 100));
    savePrefs();
    sfx.setVolume(prefs.volume);
  });

  // host screen
  $('host-copy').addEventListener('click', () => { sfx.unlock(); copyText($('host-url').textContent); });
  $('host-create').addEventListener('click', () => { sfx.unlock(); sfx.click(); createLobby(); });
  $('host-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') createLobby(); });

  // join screen
  $('join-connect').addEventListener('click', () => { sfx.unlock(); sfx.click(); connectJoin(); });
  for (const id of ['join-ip', 'join-port', 'join-name']) {
    $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') connectJoin(); });
  }

  // lobby
  $('lobby-copy').addEventListener('click', () => copyText($('lobby-url').textContent));
  $('lobby-leave').addEventListener('click', () => leaveToMenu(true));
  $('lobby-ready').addEventListener('click', () => {
    sfx.click();
    const L = app.lobby;
    if (!L || !app.me) return;
    const meP = L.players.find((p) => p.id === app.me.id);
    net.send({ type: 'ready', ready: !(meP && meP.ready) });
  });
  $('lobby-start').addEventListener('click', () => {
    sfx.click();
    hideError('lobby');
    net.send({ type: 'start' });
  });
  $('lobby-map').addEventListener('change', (e) => {
    if (!app.lobby) return;
    if (!isHost()) { renderLobby(); return; }
    net.send({ type: 'config', settings: { map: e.target.value, duration: app.lobby.settings.duration } });
  });
  $('lobby-duration').addEventListener('change', (e) => {
    if (!app.lobby) return;
    if (!isHost()) { renderLobby(); return; }
    net.send({ type: 'config', settings: { map: app.lobby.settings.map, duration: Number(e.target.value) } });
  });

  // game
  input.onPause = () => {
    if (app.screen === 'game' && !app.ended) setPaused(!app.paused);
  };
  $('hud-pause').addEventListener('click', () => setPaused(true));
  $('pause-resume').addEventListener('click', () => { sfx.click(); setPaused(false); });
  $('pause-sound').addEventListener('click', () => {
    prefs.sound = !prefs.sound;
    savePrefs();
    sfx.setEnabled(prefs.sound);
    $('set-sound').checked = prefs.sound;
    $('set-sound-label').textContent = prefs.sound ? 'On' : 'Off';
    $('pause-sound').textContent = 'Sound: ' + (prefs.sound ? 'On' : 'Off');
    if (prefs.sound) sfx.click();
  });
  $('pause-leave').addEventListener('click', () => leaveToMenu(true));
  $('reconnect-leave').addEventListener('click', () => leaveToMenu(false));

  // results
  $('results-again').addEventListener('click', () => { sfx.click(); hideError('results'); net.send({ type: 'restart' }); });
  $('results-lobby').addEventListener('click', () => { sfx.click(); net.send({ type: 'toLobby' }); });
  $('results-leave').addEventListener('click', () => leaveToMenu(true));

  window.addEventListener('resize', () => renderer.resize());
  window.addEventListener('orientationchange', () => setTimeout(() => renderer.resize(), 150));

  const unlock = () => sfx.unlock();
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock);
}

// After a page reload, try to rejoin the previous session silently.
async function tryAutoResume() {
  if (!session || !session.token || !session.host || !session.port) return;
  app.hostAddr = session.host;
  app.portAddr = session.port;
  try {
    await net.connect(session.host, session.port, 3000);
  } catch (e) {
    return;
  }
  app.pendingResume = true;
  net.send({ type: 'join', name: session.name, token: session.token });
}

wire();
loadInfo();
tryAutoResume();
