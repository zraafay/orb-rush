'use strict';
// Orb Rush LAN server: static file host, health check, WebSocket lobby and
// authoritative match loop. Uses only Node built-in modules.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { attachWebSocket } = require('./ws');
const { MAPS, MAP_BY_ID } = require('./maps');
const { Game, DURATIONS } = require('./game');

const VERSION = '1.0.0';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const WS_PATH = '/ws';
const MAX_PLAYERS = 8;
const MIN_PLAYERS = 2;
const DEFAULT_PORT = 3000;
const MAX_PORT_TRIES = 20;
const MAX_CONNECTIONS = 48;
const MSG_LIMIT_PER_SEC = 150;

const COLORS = ['#ff4d6d', '#4dc9ff', '#ffd23f', '#72f05a', '#b57bff', '#ff9b3d', '#ff6bd6', '#5b8cff'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data:; media-src 'self' data: blob:; connect-src 'self' ws: wss:; " +
    "base-uri 'none'; frame-ancestors 'none'",
};

// ---------------------------------------------------------------- arguments

function parseArgs(argv) {
  const out = { port: Number(process.env.PORT) || DEFAULT_PORT, open: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--open') out.open = true;
    else if (a === '--port' && argv[i + 1]) {
      const p = Number(argv[i + 1]);
      if (Number.isInteger(p) && p > 0 && p < 65536) { out.port = p; i++; }
    } else if (a.startsWith('--port=')) {
      const p = Number(a.slice(7));
      if (Number.isInteger(p) && p > 0 && p < 65536) out.port = p;
    }
  }
  return out;
}

const ARGS = parseArgs(process.argv.slice(2));
let actualPort = ARGS.port;

// ------------------------------------------------------------------- lobby

const lobby = {
  phase: 'idle', // idle | lobby | playing | results
  hostId: null,
  players: new Map(),
  settings: { map: MAPS[0].id, duration: 120 },
  game: null,
  results: null,
  hostTimer: null,
};

let joinCounter = 0;
const connections = new Set();
const startedAt = Date.now();

function sortedPlayers() {
  return [...lobby.players.values()].sort((a, b) => a.order - b.order);
}

function connectedPlayers() {
  return sortedPlayers().filter((p) => p.connected);
}

function lobbyState() {
  return {
    phase: lobby.phase === 'idle' ? 'lobby' : lobby.phase,
    hostId: lobby.hostId,
    settings: { map: lobby.settings.map, duration: lobby.settings.duration },
    maps: MAPS,
    durations: DURATIONS,
    minPlayers: MIN_PLAYERS,
    maxPlayers: MAX_PLAYERS,
    players: sortedPlayers().map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      ready: p.id === lobby.hostId ? true : p.ready && p.connected,
      connected: p.connected,
      host: p.id === lobby.hostId,
    })),
  };
}

function send(conn, obj) {
  if (conn && conn.open) conn.send(JSON.stringify(obj));
}

function sendPlayer(p, obj) {
  if (p && p.socket) send(p.socket, obj);
}

function broadcast(obj) {
  const text = JSON.stringify(obj);
  for (const p of lobby.players.values()) {
    if (p.socket && p.socket.open) p.socket.send(text);
  }
}

function broadcastLobby() {
  broadcast(Object.assign({ type: 'lobby' }, lobbyState()));
}

function notice(kind, text) {
  broadcast({ type: 'notice', kind, text });
}

function fail(conn, code, message) {
  send(conn, { type: 'error', code, message });
}

// ----------------------------------------------------------------- players

function cleanName(raw) {
  if (typeof raw !== 'string') return null;
  let name = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name) return null;
  const chars = Array.from(name);
  if (chars.length > 16) name = chars.slice(0, 16).join('').trim();
  if (!name) return null;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u.test(name)) return null;
  return name;
}

function nameTaken(name) {
  const lower = name.toLowerCase();
  for (const p of lobby.players.values()) {
    if (p.name.toLowerCase() === lower) return true;
  }
  return false;
}

function pickColor() {
  const used = new Set([...lobby.players.values()].map((p) => p.color));
  for (const c of COLORS) if (!used.has(c)) return c;
  return COLORS[lobby.players.size % COLORS.length];
}

function createPlayer(name) {
  return {
    id: crypto.randomBytes(8).toString('hex'),
    token: crypto.randomBytes(16).toString('hex'),
    name,
    color: pickColor(),
    ready: false,
    connected: true,
    socket: null,
    order: ++joinCounter,
    removeTimer: null,
  };
}

function sendWelcome(p) {
  sendPlayer(p, {
    type: 'welcome',
    you: { id: p.id, name: p.name, color: p.color, token: p.token, host: p.id === lobby.hostId },
    lobby: lobbyState(),
    game: lobby.phase === 'playing' && lobby.game ? { mapId: lobby.settings.map } : null,
    results: lobby.phase === 'results' ? lobby.results : null,
  });
}

// ------------------------------------------------------------------- lobby

function clearHostTimer() {
  if (lobby.hostTimer) { clearTimeout(lobby.hostTimer); lobby.hostTimer = null; }
}

function closeLobby() {
  clearHostTimer();
  const players = [...lobby.players.values()];
  lobby.players.clear();
  lobby.phase = 'idle';
  lobby.hostId = null;
  lobby.game = null;
  lobby.results = null;
  lobby.settings = { map: MAPS[0].id, duration: 120 };
  for (const p of players) {
    clearTimeout(p.removeTimer);
    p.removeTimer = null;
    p.connected = false;
    if (p.socket) {
      p.socket.ctx.player = null;
      p.socket.close(4000, 'Lobby closed');
      p.socket = null;
    }
  }
  console.log('[lobby] closed');
}

// Give the host role to the next connected player, or close the lobby.
function promoteHost() {
  clearHostTimer();
  const cands = connectedPlayers();
  if (cands.length === 0) { closeLobby(); return; }
  if (lobby.hostId && lobby.players.has(lobby.hostId) && lobby.players.get(lobby.hostId).connected) return;
  const next = cands[0];
  lobby.hostId = next.id;
  next.ready = true;
  broadcastLobby();
  notice('host', next.name + ' is now the host');
}

function scheduleHostTransfer() {
  clearHostTimer();
  lobby.hostTimer = setTimeout(() => {
    lobby.hostTimer = null;
    const host = lobby.hostId ? lobby.players.get(lobby.hostId) : null;
    if (lobby.phase === 'idle') return;
    if (host && host.connected) return;
    console.log('[lobby] host did not return, choosing a new host');
    promoteHost();
  }, 15000);
}

function scheduleRemove(p, ms) {
  clearTimeout(p.removeTimer);
  p.removeTimer = setTimeout(() => {
    p.removeTimer = null;
    if (!p.connected && lobby.players.has(p.id)) removePlayer(p, false);
  }, ms);
}

// Remove a player from the lobby and from any running match.
function removePlayer(p, explicit) {
  if (!lobby.players.has(p.id)) return;
  clearTimeout(p.removeTimer);
  p.removeTimer = null;
  lobby.players.delete(p.id);
  if (p.socket) {
    const sock = p.socket;
    p.socket = null;
    sock.ctx.player = null;
    if (explicit) sock.close(4000, 'Left');
  }
  p.connected = false;
  if (lobby.game) lobby.game.removePlayer(p.id);
  const wasHost = p.id === lobby.hostId;
  console.log('[lobby] ' + p.name + ' removed' + (explicit ? ' (left)' : ' (timeout)'));

  if (lobby.phase === 'playing') {
    notice('leave', p.name + ' left the match');
    if (lobby.players.size === 0) { closeLobby(); return; }
    if (wasHost) promoteHost();
    broadcastLobby();
    return;
  }

  notice('leave', p.name + ' left the lobby');
  if (lobby.players.size === 0) { closeLobby(); return; }
  if (wasHost) {
    lobby.hostId = null;
    promoteHost();
    if (lobby.phase === 'idle') return;
  }
  broadcastLobby();
}

function handleHost(conn, msg) {
  if (conn.ctx.player) return fail(conn, 'ALREADY_IN', 'You are already in the lobby.');
  const name = cleanName(msg.name);
  if (!name) return fail(conn, 'INVALID_NAME', 'Enter a name with 1-16 letters or numbers.');
  if (lobby.phase !== 'idle') return fail(conn, 'LOBBY_EXISTS', 'A lobby is already open on this server. Use Join Game instead.');

  const p = createPlayer(name);
  p.ready = true;
  lobby.players.set(p.id, p);
  lobby.phase = 'lobby';
  lobby.hostId = p.id;
  lobby.settings = { map: MAPS[0].id, duration: 120 };
  lobby.results = null;
  lobby.game = null;
  p.socket = conn;
  conn.ctx.player = p;
  console.log('[lobby] opened by ' + p.name);
  sendWelcome(p);
  broadcastLobby();
}

function handleJoin(conn, msg) {
  if (conn.ctx.player) return fail(conn, 'ALREADY_IN', 'You are already in the lobby.');

  // Resume an existing session with its secret token.
  if (typeof msg.token === 'string' && msg.token.length >= 16 && msg.token.length <= 128) {
    let found = null;
    for (const p of lobby.players.values()) if (p.token === msg.token) { found = p; break; }
    if (!found) return fail(conn, 'UNKNOWN_SESSION', 'Your previous session has ended. Please join again.');
    if (found.socket && found.socket !== conn) {
      const old = found.socket;
      old.ctx.player = null;
      old.close(4001, 'Replaced by a newer connection');
    }
    clearTimeout(found.removeTimer);
    found.removeTimer = null;
    if (found.id === lobby.hostId) clearHostTimer();
    found.socket = conn;
    found.connected = true;
    conn.ctx.player = found;
    if (lobby.game) lobby.game.setConnected(found.id, true);
    console.log('[lobby] ' + found.name + ' reconnected');
    sendWelcome(found);
    broadcastLobby();
    notice('reconnect', found.name + ' reconnected');
    return;
  }

  if (lobby.phase === 'idle') return fail(conn, 'NO_LOBBY', 'No lobby exists yet. Ask the host to open a lobby first.');
  if (lobby.phase === 'playing') return fail(conn, 'MATCH_IN_PROGRESS', 'A match is in progress. You can join when it ends.');
  const name = cleanName(msg.name);
  if (!name) return fail(conn, 'INVALID_NAME', 'Enter a name with 1-16 letters or numbers.');
  if (nameTaken(name)) return fail(conn, 'NAME_TAKEN', 'The name "' + name + '" is already in use. Pick another name.');
  if (lobby.players.size >= MAX_PLAYERS) return fail(conn, 'LOBBY_FULL', 'The lobby is full (max 8 players).');

  const p = createPlayer(name);
  lobby.players.set(p.id, p);
  p.socket = conn;
  conn.ctx.player = p;
  console.log('[lobby] ' + p.name + ' joined');
  sendWelcome(p);
  broadcastLobby();
  notice('join', p.name + ' joined the lobby');
}

function handleReady(conn, msg) {
  const p = conn.ctx.player;
  if (!p) return;
  if (lobby.phase !== 'lobby') return;
  if (p.id === lobby.hostId) { p.ready = true; return; }
  p.ready = msg.ready === true;
  broadcastLobby();
}

function handleConfig(conn, msg) {
  const p = conn.ctx.player;
  if (!p || p.id !== lobby.hostId) return fail(conn, 'NOT_HOST', 'Only the host can change settings.');
  if (lobby.phase !== 'lobby') return fail(conn, 'BAD_PHASE', 'Settings can only be changed in the lobby.');
  const s = msg.settings;
  if (!s || typeof s !== 'object') return;
  let changed = false;
  if (typeof s.map === 'string' && MAP_BY_ID.has(s.map) && lobby.settings.map !== s.map) {
    lobby.settings.map = s.map;
    changed = true;
  }
  if (DURATIONS.includes(s.duration) && lobby.settings.duration !== s.duration) {
    lobby.settings.duration = s.duration;
    changed = true;
  }
  if (changed) broadcastLobby();
}

// Players who dropped before the match start sit out and lose their slot.
function dropDisconnected() {
  for (const p of sortedPlayers()) {
    if (!p.connected) removePlayer(p, false);
  }
}

function startMatch(list) {
  const map = MAP_BY_ID.get(lobby.settings.map) || MAPS[0];
  lobby.phase = 'playing';
  lobby.results = null;
  lobby.game = new Game(map, { duration: lobby.settings.duration }, list.map((p) => ({ id: p.id, name: p.name, color: p.color })));
  broadcast({
    type: 'game_start',
    mapId: map.id,
    settings: { map: map.id, duration: lobby.settings.duration },
    players: list.map((p) => ({ id: p.id, name: p.name, color: p.color })),
  });
  broadcastLobby();
  console.log('[match] started: ' + list.map((p) => p.name).join(', ') + ' on ' + map.name + ' (' + lobby.settings.duration + 's)');
}

function handleStart(conn) {
  const p = conn.ctx.player;
  if (!p || p.id !== lobby.hostId) return fail(conn, 'NOT_HOST', 'Only the host can start the match.');
  if (lobby.phase !== 'lobby') return fail(conn, 'BAD_PHASE', 'The match cannot start now.');
  dropDisconnected();
  if (lobby.phase === 'idle') return;
  const list = connectedPlayers();
  if (list.length < MIN_PLAYERS) {
    return fail(conn, 'NOT_ENOUGH_PLAYERS', 'You need at least ' + MIN_PLAYERS + ' players to start. Share the address so friends can join.');
  }
  const notReady = list.filter((q) => q.id !== lobby.hostId && !q.ready);
  if (notReady.length) {
    return fail(conn, 'NOT_ALL_READY', 'Waiting for: ' + notReady.map((q) => q.name).join(', '));
  }
  startMatch(list);
}

function handleRestart(conn) {
  const p = conn.ctx.player;
  if (!p || p.id !== lobby.hostId) return fail(conn, 'NOT_HOST', 'Only the host can restart the match.');
  if (lobby.phase !== 'results') return fail(conn, 'BAD_PHASE', 'No finished match to restart.');
  dropDisconnected();
  if (lobby.phase === 'idle') return;
  const list = connectedPlayers();
  if (list.length < MIN_PLAYERS) {
    return fail(conn, 'NOT_ENOUGH_PLAYERS', 'You need at least ' + MIN_PLAYERS + ' players to play again.');
  }
  startMatch(list);
}

function handleToLobby(conn) {
  const p = conn.ctx.player;
  if (!p || p.id !== lobby.hostId) return fail(conn, 'NOT_HOST', 'Only the host can return to the lobby.');
  if (lobby.phase !== 'results') return fail(conn, 'BAD_PHASE', 'You are not on the results screen.');
  lobby.phase = 'lobby';
  lobby.results = null;
  for (const q of lobby.players.values()) q.ready = q.id === lobby.hostId;
  broadcastLobby();
}

function handleInput(conn, msg) {
  const p = conn.ctx.player;
  if (!p || lobby.phase !== 'playing' || !lobby.game) return;
  let x = Number(msg.x);
  let y = Number(msg.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) { x = 0; y = 0; }
  x = Math.max(-1, Math.min(1, x));
  y = Math.max(-1, Math.min(1, y));
  const len = Math.hypot(x, y);
  if (len > 1) { x /= len; y /= len; }
  lobby.game.setInput(p.id, x, y, msg.dash === true);
}

function handleLeave(conn) {
  const p = conn.ctx.player;
  if (!p) return;
  removePlayer(p, true);
}

function finishMatch(game) {
  const results = game.results();
  lobby.phase = 'results';
  lobby.results = results;
  lobby.game = null;
  for (const q of lobby.players.values()) q.ready = q.id === lobby.hostId;
  console.log('[match] finished. Winner: ' + (results[0] ? results[0].name + ' (' + results[0].score + ')' : 'nobody'));
  broadcast({ type: 'game_end', results });
  broadcastLobby();
}

// ------------------------------------------------------------- connections

function onMessage(conn, text) {
  const now = Date.now();
  if (now - conn.ctx.windowStart > 1000) {
    conn.ctx.windowStart = now;
    conn.ctx.msgCount = 0;
  }
  conn.ctx.msgCount++;
  if (conn.ctx.msgCount > MSG_LIMIT_PER_SEC) return; // silently drop floods

  let msg;
  try { msg = JSON.parse(text); } catch (e) { return; }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') return;

  switch (msg.type) {
    case 'ping':
      if (Number.isFinite(msg.t)) send(conn, { type: 'pong', t: msg.t, now: Date.now() });
      return;
    case 'host': handleHost(conn, msg); return;
    case 'join': handleJoin(conn, msg); return;
    case 'ready': handleReady(conn, msg); return;
    case 'config': handleConfig(conn, msg); return;
    case 'start': handleStart(conn); return;
    case 'restart': handleRestart(conn); return;
    case 'toLobby': handleToLobby(conn); return;
    case 'input': handleInput(conn, msg); return;
    case 'leave': handleLeave(conn); return;
    default: return; // ignore unknown message types
  }
}

function onConnection(conn) {
  if (connections.size >= MAX_CONNECTIONS) { conn.close(1013, 'Server busy'); return; }
  connections.add(conn);
  conn.ctx = { player: null, windowStart: Date.now(), msgCount: 0 };
  conn.on('message', (text) => {
    try { onMessage(conn, text); } catch (err) {
      console.error('[error] message handler:', err && err.message);
    }
  });
  conn.on('close', () => {
    connections.delete(conn);
    onDisconnect(conn);
  });
}

function onDisconnect(conn) {
  const p = conn.ctx.player;
  if (!p) return;
  conn.ctx.player = null;
  if (p.socket !== conn) return; // already replaced by a new connection
  p.socket = null;
  p.connected = false;
  p.ready = false;
  if (lobby.game) lobby.game.setConnected(p.id, false);
  console.log('[lobby] ' + p.name + ' disconnected (' + lobby.phase + ')');

  if (lobby.phase === 'playing') {
    notice('disconnect', p.name + ' lost connection');
    scheduleRemove(p, 180000);
    if (p.id === lobby.hostId) scheduleHostTransfer();
    broadcastLobby();
    return;
  }
  notice('disconnect', p.name + ' disconnected');
  scheduleRemove(p, 60000);
  if (p.id === lobby.hostId) scheduleHostTransfer();
  broadcastLobby();
}

// --------------------------------------------------------- simulation loop

let lastTime = process.hrtime.bigint();
let acc = 0;
let stepsSinceBroadcast = 0;
setInterval(() => {
  const now = process.hrtime.bigint();
  let dt = Number(now - lastTime) / 1e9;
  lastTime = now;
  if (dt > 0.25) dt = 0.25;

  const game = lobby.game;
  if (!game || lobby.phase !== 'playing') { acc = 0; stepsSinceBroadcast = 0; return; }

  acc += dt;
  const STEP = 1 / 60;
  let steps = 0;
  while (acc >= STEP && steps < 6) {
    game.step(STEP);
    acc -= STEP;
    steps++;
    stepsSinceBroadcast++;
    if (game.phase === 'ended') break;
  }
  if (acc > STEP) acc = 0;

  // Send a snapshot about 30 times per second, whatever the timer jitter is.
  if (stepsSinceBroadcast >= 2 || game.phase === 'ended') {
    stepsSinceBroadcast = 0;
    broadcast(game.snapshot());
  }
  if (game.phase === 'ended') finishMatch(game);
}, 8);

// Heartbeat: drop dead connections (for example a phone that lost Wi-Fi).
setInterval(() => {
  for (const conn of connections) {
    if (!conn.open) { connections.delete(conn); continue; }
    if (!conn.isAlive) { conn.destroy(); continue; }
    conn.isAlive = false;
    conn.ping();
  }
}, 15000);

// -------------------------------------------------------------- HTTP server

function lanAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const ni of ifaces[name] || []) {
      if (ni.family !== 'IPv4' || ni.internal) continue;
      if (ni.address.startsWith('169.254.')) continue;
      out.push({ ip: ni.address, iface: name });
    }
  }
  const virtualRe = /(virtual|vmware|vbox|virtualbox|hyper-v|vethernet|wsl|docker|tailscale|zerotier|bluetooth|radmin|hamachi|^tun|^tap|npcap|loopback|wintun|wireguard)/i;
  const wifiRe = /(wi-?fi|wlan|wireless)/i;
  const score = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  // Real Wi-Fi adapters first, then normal LAN adapters, then virtual ones.
  const rank = (a) => (virtualRe.test(a.iface) ? 4 : 0) + (wifiRe.test(a.iface) ? 0 : 2) + score(a.ip) * 0.1;
  out.sort((a, b) => rank(a) - rank(b));
  return out;
}

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  }, SECURITY_HEADERS));
  res.end(body);
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Length': 0 });
    res.end();
    return;
  }
  let rel;
  try { rel = decodeURIComponent(pathname); } catch (e) { rel = null; }
  if (rel === null || rel.includes('\0')) { res.writeHead(400, { 'Content-Length': 0 }); res.end(); return; }
  if (rel === '/') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Length': 0 });
    res.end();
    return;
  }
  const base = path.basename(filePath);
  if (base.startsWith('.')) { res.writeHead(404, { 'Content-Length': 0 }); res.end(); return; }

  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, SECURITY_HEADERS));
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const headers = Object.assign({
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
    }, SECURITY_HEADERS);
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => { try { res.destroy(); } catch (e) { /* ignore */ } });
    stream.pipe(res);
  });
}

const httpServer = http.createServer((req, res) => {
  let pathname = '/';
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch (e) { pathname = '/'; }

  if (req.method === 'GET' && pathname === '/health') {
    json(res, 200, {
      status: 'ok',
      name: 'Orb Rush',
      version: VERSION,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      phase: lobby.phase,
      players: connectedPlayers().length,
      time: new Date().toISOString(),
    });
    return;
  }
  if (req.method === 'GET' && pathname === '/api/info') {
    const addrs = lanAddresses();
    json(res, 200, {
      name: 'Orb Rush',
      version: VERSION,
      port: actualPort,
      defaultPort: DEFAULT_PORT,
      addresses: addrs.map((a) => ({ ip: a.ip, iface: a.iface, url: 'http://' + a.ip + ':' + actualPort })),
      phase: lobby.phase,
      hostOpen: lobby.phase !== 'idle',
      players: connectedPlayers().length,
    });
    return;
  }
  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  serveStatic(req, res, pathname);
});

attachWebSocket(httpServer, WS_PATH, onConnection);

// ------------------------------------------------------------- start server

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { stdio: 'ignore', detached: true }).unref();
    } else {
      spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
    }
  } catch (e) { /* the user can open the address by hand */ }
}

function banner() {
  const addrs = lanAddresses();
  const line = '='.repeat(62);
  console.log('\n' + line);
  console.log('  ORB RUSH - LAN party server v' + VERSION);
  console.log(line);
  console.log('  This PC:     http://localhost:' + actualPort);
  if (addrs.length === 0) {
    console.log('  Wi-Fi:       no LAN address found. Connect this PC to Wi-Fi or a hotspot.');
  } else {
    console.log('  Share this:  http://' + addrs[0].ip + ':' + actualPort);
    for (let i = 1; i < addrs.length; i++) {
      console.log('  Other:       http://' + addrs[i].ip + ':' + actualPort + '  (' + addrs[i].iface + ')');
    }
  }
  console.log(line);
  console.log('  1. Click "Host Game" in the browser window.');
  console.log('  2. Friends on the same Wi-Fi open the Share address.');
  console.log('  3. If Windows asks about the firewall, allow Private networks.');
  console.log('  Keep this window open during the game. Press Ctrl+C to stop.');
  console.log(line + '\n');
}

function listen(port, attempt) {
  const onError = (err) => {
    httpServer.removeListener('listening', onListening);
    if (err && err.code === 'EADDRINUSE' && attempt < MAX_PORT_TRIES) {
      console.log('[server] Port ' + port + ' is busy, trying ' + (port + 1) + '...');
      listen(port + 1, attempt + 1);
    } else {
      console.error('[server] Could not start the server: ' + (err && err.message));
      console.error('[server] Try closing other game servers, or run: node server/server.js --port 3100');
      process.exit(1);
    }
  };
  const onListening = () => {
    httpServer.removeListener('error', onError);
    actualPort = port;
    banner();
    if (ARGS.open) openBrowser('http://localhost:' + port + '/');
  };
  httpServer.once('error', onError);
  httpServer.once('listening', onListening);
  httpServer.listen(port, '0.0.0.0');
}

process.on('uncaughtException', (err) => {
  console.error('[error] unexpected:', err && err.stack ? err.stack : err);
});
process.on('SIGINT', () => { console.log('\n[server] stopped'); process.exit(0); });
process.on('SIGTERM', () => { process.exit(0); });

listen(ARGS.port, 0);
