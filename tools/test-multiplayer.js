'use strict';
// End-to-end multiplayer test for the Orb Rush LAN server.
// Starts a real server, connects 9 scripted players over real WebSockets,
// plays two full matches and checks the rules from the outside.
// Run: node tools/test-multiplayer.js

const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const { TestWS } = require('./wsclient');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.TEST_PORT || 3311);
const BASE = 'http://127.0.0.1:' + PORT;
const WSURL = 'ws://127.0.0.1:' + PORT + '/ws';

let passed = 0;
let failed = 0;
const failures = [];

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function check(cond, label, extra) {
  if (cond) {
    passed++;
    console.log('  PASS  ' + label);
  } else {
    failed++;
    failures.push(label);
    console.log('  FAIL  ' + label + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : ''));
  }
}

async function step(name, fn) {
  console.log('\n[' + name + ']');
  try {
    await fn();
  } catch (err) {
    failed++;
    failures.push(name + ': ' + err.message);
    console.log('  FAIL  step threw: ' + (err && err.stack ? err.stack : err));
  }
}

async function waitUntil(fn, ms, label) {
  const end = Date.now() + ms;
  for (;;) {
    let v;
    try { v = fn(); } catch (e) { v = false; }
    if (v) return v;
    if (Date.now() > end) throw new Error('timeout waiting for ' + label);
    await sleep(20);
  }
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.setTimeout(3000, () => { req.destroy(new Error('http timeout')); });
  });
}

// ------------------------------------------------------------ fake clients

function makeClient(label) {
  const c = {
    label,
    ws: null,
    id: null,
    welcome: null,
    lobby: null,
    gameStart: null,
    gameEnd: null,
    lastState: null,
    stateCount: 0,
    recent: [],
    events: [],
    errors: [],
    notices: [],
    pongs: [],
    scores: {}, // expected score per player id, computed only from server events
  };
  c.attach = (ws) => {
    c.ws = ws;
    ws.on('message', (text) => {
      let m;
      try { m = JSON.parse(text); } catch (e) { return; }
      switch (m.type) {
        case 'welcome':
          c.welcome = m; c.id = m.you.id; c.lobby = m.lobby; c.token = m.you.token;
          break;
        case 'lobby': c.lobby = m; break;
        case 'game_start':
          c.gameStart = m; c.gameEnd = null; c.lastState = null; c.stateCount = 0; c.recent = []; c.events = []; c.scores = {};
          break;
        case 'state':
          c.lastState = m; c.stateCount++;
          c.recent.push({ tick: m.tick, p: m.p, g: m.g, time: m.time });
          if (c.recent.length > 120) c.recent.shift();
          for (const e of m.e) {
            c.events.push(e);
            if (e.t === 'pickup' && e.id) c.scores[e.id] = (c.scores[e.id] || 0) + e.v;
            if (e.t === 'hit' && e.b) c.scores[e.b] = (c.scores[e.b] || 0) - e.drop;
          }
          break;
        case 'game_end': c.gameEnd = m; break;
        case 'error': c.errors.push(m); break;
        case 'notice': c.notices.push(m); break;
        case 'pong': c.pongs.push(m); break;
        default: break;
      }
    });
  };
  c.send = (obj) => c.ws.send(obj);
  return c;
}

async function openClient(label) {
  const ws = new TestWS(WSURL);
  await ws.connect();
  const c = makeClient(label);
  c.attach(ws);
  return c;
}

function playerIn(c, id) {
  if (!c.lastState) return null;
  const row = c.lastState.p.find((r) => r[0] === id);
  if (!row) return null;
  return { id: row[0], x: row[1], y: row[2], flags: row[3], score: row[4], dashCd: row[5], stun: row[6] };
}

// ------------------------------------------------------------------- main

let server = null;

async function main() {
  server = spawn(process.execPath, [path.join(ROOT, 'server', 'server.js'), '--port', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d.toString(); });
  server.stderr.on('data', (d) => { serverLog += d.toString(); });

  // Wait for the server to listen.
  for (let i = 0; i < 100; i++) {
    try {
      const r = await httpGet(BASE + '/health');
      if (r.status === 200) break;
    } catch (e) { /* not up yet */ }
    await sleep(100);
    if (i === 99) throw new Error('server did not start. Log:\n' + serverLog);
  }

  const A = await openClient('Alice');

  await step('Health check and static hosting', async () => {
    const h = JSON.parse((await httpGet(BASE + '/health')).body);
    check(h.status === 'ok' && h.name === 'Orb Rush', 'GET /health returns status ok', h);
    const info = JSON.parse((await httpGet(BASE + '/api/info')).body);
    check(info.port === PORT && Array.isArray(info.addresses), 'GET /api/info returns port and LAN addresses', info);
    const idx = await httpGet(BASE + '/');
    check(idx.status === 200 && /<html/i.test(idx.body), 'GET / serves the game page');
    check(/default-src 'self'/.test(idx.headers['content-security-policy'] || ''), 'CSP header blocks external content');
    const trav = await httpGet(BASE + '/..%2f..%2fpackage.json');
    check(trav.status === 403 || trav.status === 404, 'Path traversal to project root is blocked', trav.status);
    const dot = await httpGet(BASE + '/../server/server.js');
    check(dot.status === 403 || dot.status === 404, 'Path traversal to server source is blocked', dot.status);
    const bad = await httpGet(BASE + '/no-such-file.js');
    check(bad.status === 404, 'Unknown file returns 404', bad.status);
  });

  await step('Join before any lobby exists is rejected', async () => {
    const X = await openClient('Early');
    X.send({ type: 'join', name: 'Early' });
    await waitUntil(() => X.errors.length > 0, 2000, 'NO_LOBBY error');
    check(X.errors[0].code === 'NO_LOBBY', 'Join without a lobby gives NO_LOBBY', X.errors[0]);
    X.ws.close();
  });

  await step('Host creates the lobby', async () => {
    A.send({ type: 'host', name: 'Alice' });
    await waitUntil(() => A.welcome && A.lobby, 2000, 'welcome');
    check(A.welcome.you.host === true, 'Host is flagged as host');
    check(A.lobby.phase === 'lobby' && A.lobby.players.length === 1, 'Lobby phase with 1 player');
    check(/^[0-9a-f]{32}$/.test(A.token || ''), 'Session token is a 32-char random secret');
    check(A.lobby.maps.length >= 3 && A.lobby.durations.includes(60), 'Lobby carries maps and duration options');
  });

  await step('A second host is rejected', async () => {
    const B = await openClient('Bob');
    B.send({ type: 'host', name: 'Bob' });
    await waitUntil(() => B.errors.length > 0, 2000, 'LOBBY_EXISTS');
    check(B.errors[0].code === 'LOBBY_EXISTS', 'Second Host Game gives LOBBY_EXISTS', B.errors[0]);
    B.ws.close();
  });

  await step('Name validation', async () => {
    const cases = [
      ['', 'INVALID_NAME'],
      ['   ', 'INVALID_NAME'],
      ['<script>alert(1)</script>', 'INVALID_NAME'],
      ['<img src=x>', 'INVALID_NAME'],
      ['a'.repeat(40), null], // gets trimmed to 16 chars and accepted
    ];
    for (const [name, code] of cases) {
      const C = await openClient('NameTest');
      C.send({ type: 'join', name });
      if (code) {
        await waitUntil(() => C.errors.length > 0, 2000, 'error for name ' + JSON.stringify(name));
        check(C.errors[0].code === code, 'Name ' + JSON.stringify(name) + ' rejected with ' + code, C.errors[0]);
        C.ws.close();
      } else {
        await waitUntil(() => C.welcome, 2000, 'welcome for long name');
        check(C.welcome.you.name.length === 16, 'Long name is cut to 16 characters', C.welcome.you.name);
        C.send({ type: 'leave' });
        C.ws.close();
        await sleep(150);
      }
    }
  });

  // Join 7 more players -> 8 total, then a 9th must fail.
  const names = ['Bob', 'Carol', 'Dave', 'Eve', 'Frank', 'Gina', 'Hank'];
  const players = { Alice: A };

  await step('Players join up to the 8-player limit; 9th is rejected', async () => {
    for (const n of names) {
      const c = await openClient(n);
      players[n] = c;
      c.send({ type: 'join', name: n });
      await waitUntil(() => c.welcome && c.lobby, 2000, 'welcome ' + n);
      check(c.welcome.you.host === false, n + ' joined as a normal player');
    }
    await waitUntil(() => A.lobby.players.length === 8, 2000, 'lobby of 8');
    check(A.lobby.players.length === 8, 'Host sees all 8 players');
    check(A.lobby.players.filter((p) => p.connected).length === 8, 'All 8 players are connected');
    const N = await openClient('Ninth');
    N.send({ type: 'join', name: 'Ninth' });
    await waitUntil(() => N.errors.length > 0, 2000, 'LOBBY_FULL');
    check(N.errors[0].code === 'LOBBY_FULL', '9th player gets LOBBY_FULL', N.errors[0]);
    N.ws.close();
  });

  await step('Duplicate identities are rejected', async () => {
    const D = await openClient('Dup');
    D.send({ type: 'join', name: 'bob' });
    await waitUntil(() => D.errors.length > 0, 2000, 'NAME_TAKEN');
    check(D.errors[0].code === 'NAME_TAKEN', 'Case-insensitive duplicate name gives NAME_TAKEN', D.errors[0]);
    // A second session that already joined cannot join again.
    players.Bob.send({ type: 'join', name: 'Bob2' });
    await waitUntil(() => players.Bob.errors.length > 0, 2000, 'ALREADY_IN');
    check(players.Bob.errors[0].code === 'ALREADY_IN', 'An already joined socket cannot join twice', players.Bob.errors[0]);
    // Forged token must not take over someone else's identity.
    const T = await openClient('Token');
    T.send({ type: 'join', name: 'Token', token: 'deadbeefdeadbeefdeadbeefdeadbeef' });
    await waitUntil(() => T.errors.length > 0, 2000, 'UNKNOWN_SESSION');
    check(T.errors[0].code === 'UNKNOWN_SESSION', 'Forged session token is rejected', T.errors[0]);
    D.ws.close();
    T.ws.close();
  });

  await step('Ready / unready is broadcast to everyone', async () => {
    players.Bob.send({ type: 'ready', ready: true });
    await waitUntil(() => A.lobby.players.find((p) => p.name === 'Bob').ready === true, 2000, 'Bob ready');
    check(A.lobby.players.find((p) => p.name === 'Bob').ready === true, 'Host sees Bob as ready');
    await waitUntil(() => players.Carol.lobby.players.find((p) => p.name === 'Bob').ready === true, 2000, 'Carol sees Bob ready');
    check(true, 'Other players see Bob as ready');
    players.Bob.send({ type: 'ready', ready: false });
    await waitUntil(() => A.lobby.players.find((p) => p.name === 'Bob').ready === false, 2000, 'Bob unready');
    check(A.lobby.players.find((p) => p.name === 'Bob').ready === false, 'Unready works');
    players.Bob.send({ type: 'ready', ready: true });
  });

  await step('Only the host can change settings and start', async () => {
    players.Bob.send({ type: 'config', settings: { map: 'cross', duration: 90 } });
    await waitUntil(() => players.Bob.errors.length >= 2, 2000, 'NOT_HOST config');
    check(players.Bob.errors[players.Bob.errors.length - 1].code === 'NOT_HOST', 'Non-host config gives NOT_HOST');
    players.Bob.send({ type: 'start' });
    await waitUntil(() => players.Bob.errors.some((e) => e.code === 'NOT_HOST' && /start/i.test(e.message)), 2000, 'NOT_HOST start');
    check(true, 'Non-host start gives NOT_HOST');
    const cfg = A.lobby.players && A.lobby.settings;
    check(cfg.map === 'pillars' && cfg.duration === 120, 'Lobby settings unchanged by rejected config', cfg);
  });

  await step('Host changes settings; start is blocked until all are ready', async () => {
    A.send({ type: 'config', settings: { map: 'maze', duration: 60 } });
    await waitUntil(() => players.Carol.lobby.settings.map === 'maze' && players.Carol.lobby.settings.duration === 60, 2000, 'config applied');
    check(true, 'New map and duration reach every client');
    A.send({ type: 'config', settings: { map: 'hacked-map', duration: 99999 } });
    await sleep(200);
    check(players.Carol.lobby.settings.map === 'maze' && players.Carol.lobby.settings.duration === 60, 'Invalid settings values are ignored');
    A.send({ type: 'start' });
    await waitUntil(() => A.errors.some((e) => e.code === 'NOT_ALL_READY'), 2000, 'NOT_ALL_READY');
    check(true, 'Start with unready players gives NOT_ALL_READY');
    for (const n of ['Carol', 'Dave', 'Eve', 'Frank', 'Gina', 'Hank']) players[n].send({ type: 'ready', ready: true });
    await waitUntil(() => A.lobby.players.every((p) => p.ready), 2000, 'all ready');
    check(true, 'All players ready');
  });

  let T0 = 0;
  await step('Host starts the match; all clients get the same game_start', async () => {
    T0 = Date.now();
    A.send({ type: 'start' });
    await waitUntil(() => Object.values(players).every((c) => c.gameStart), 2000, 'game_start for all');
    const gs = A.gameStart;
    check(gs.mapId === 'maze' && gs.settings.duration === 60, 'Match uses selected map and duration', { mapId: gs.mapId, settings: gs.settings });
    check(gs.players.length === 8, 'All 8 players are in the match');
    const ok = Object.values(players).every((c) => JSON.stringify(c.gameStart) === JSON.stringify(gs));
    check(ok, 'Every client receives the same game_start');
    await waitUntil(() => A.lobby.phase === 'playing', 2000, 'lobby phase playing');
    check(A.lobby.phase === 'playing', 'Lobby enters playing phase');
  });

  await step('Countdown, then live snapshots at about 30 Hz', async () => {
    await waitUntil(() => A.lastState && A.lastState.phase === 'countdown', 2000, 'countdown state');
    check(A.lastState.cd === 3 || A.lastState.cd === 2, 'Countdown value is sent', A.lastState.cd);
    // During countdown players must not move.
    players.Bob.send({ type: 'input', x: 1, y: 0, dash: false });
    await sleep(300);
    const pre = playerIn(players.Bob, players.Bob.id);
    check(pre && Math.abs(pre.x - 790) < 1, 'Players cannot move during the countdown', pre);
    players.Bob.send({ type: 'input', x: 0, y: 0, dash: false });
    await waitUntil(() => A.lastState.phase === 'playing', 5000, 'playing phase');
    check(true, 'Countdown ends and the match goes live');
    const c0 = players.Bob.stateCount;
    await sleep(2000);
    const rate = (players.Bob.stateCount - c0) / 2;
    check(rate >= 22 && rate <= 40, 'Snapshot rate is about 30 per second', rate.toFixed(1));
    check(A.events.some((e) => e.t === 'go'), '"go" event was sent');
    check(A.lastState.time < 60 && A.lastState.time > 55, 'Match timer counts down', A.lastState.time);
  });

  await step('Inputs move players and stay inside the arena', async () => {
    // Bob spawned at the right-middle spawn point (index 1).
    await sleep(100);
    players.Bob.send({ type: 'input', x: 1, y: 0, dash: false });
    const before = playerIn(A, players.Bob.id).x;
    await sleep(400);
    const after = playerIn(A, players.Bob.id).x;
    check(after - before > 80, 'Bob moves right when he sends input', { before, after });
    players.Bob.send({ type: 'input', x: 0, y: 0 });
    // Out-of-range values get clamped, never teleport.
    players.Carol.send({ type: 'input', x: 99999, y: -99999 });
    await sleep(500);
    const c = playerIn(A, players.Carol.id);
    check(c.x >= 24 && c.x <= 976 && c.y >= 24 && c.y <= 696, 'Clamped input keeps Carol inside walls', c);
    players.Carol.send({ type: 'input', x: 0, y: 0 });
    // NaN / junk must not break the server.
    players.Carol.send({ type: 'input', x: 'abc', y: null });
    await sleep(150);
    const c2 = playerIn(A, players.Carol.id);
    check(Number.isFinite(c2.x) && Number.isFinite(c2.y), 'Non-numeric input is ignored safely', c2);
    players.Carol.send({ type: 'input', x: 0, y: 0 });
  });

  await step('All clients see identical snapshots', async () => {
    await sleep(120);
    const carolByTick = new Map(players.Carol.recent.map((s) => [s.tick, s]));
    let compared = 0;
    let identical = true;
    for (const s of A.recent) {
      const o = carolByTick.get(s.tick);
      if (!o) continue;
      compared++;
      if (JSON.stringify(o.p) !== JSON.stringify(s.p) || JSON.stringify(o.g) !== JSON.stringify(s.g) || o.time !== s.time) identical = false;
    }
    check(compared >= 10, 'Host and Carol share many of the same ticks', compared);
    check(identical, 'Shared ticks have identical player, gem and timer data');
    const bobByTick = new Map(players.Bob.recent.map((s) => [s.tick, s]));
    let identical3 = compared > 0;
    for (const s of A.recent) {
      const o = bobByTick.get(s.tick);
      if (o && JSON.stringify(o.p) !== JSON.stringify(s.p)) identical3 = false;
    }
    check(identical3, 'Host, Bob and Carol all see the same game state');
  });

  await step('Dash requests are validated and rate-limited by the server', async () => {
    const before = A.events.filter((e) => e.t === 'dash' && e.id === players.Bob.id).length;
    for (let i = 0; i < 12; i++) {
      players.Bob.send({ type: 'input', x: -1, y: 0, dash: true });
      await sleep(15);
    }
    await sleep(600);
    const after = A.events.filter((e) => e.t === 'dash' && e.id === players.Bob.id).length;
    check(after - before === 1, '12 rapid dash requests produce exactly 1 dash', after - before);
    await sleep(1700);
    players.Bob.send({ type: 'input', x: -1, y: 0, dash: true });
    await sleep(200);
    const after2 = A.events.filter((e) => e.t === 'dash' && e.id === players.Bob.id).length;
    check(after2 - before === 2, 'Dash works again after the cooldown', after2 - before);
    players.Bob.send({ type: 'input', x: 0, y: 0 });
  });

  await step('Clients cannot change their own score or inject state', async () => {
    const bobExpected = () => {
      // Recompute from Bob's own event stream (pickups minus dropped gems).
      let s = 0;
      for (const e of A.events) {
        if (e.t === 'pickup' && e.id === players.Bob.id) s += e.v;
        if (e.t === 'hit' && e.b === players.Bob.id) s -= e.drop;
      }
      return s;
    };
    const sBefore = playerIn(A, players.Bob.id).score;
    players.Bob.send({ type: 'score', value: 9999 });
    players.Bob.send({ type: 'cheat', score: 9999, id: players.Bob.id });
    players.Bob.send({ type: 'input', x: 0, y: 0, score: 9999, points: 500 });
    players.Bob.send({ type: 'game_end', results: [{ id: players.Bob.id, score: 9999, rank: 1 }] });
    await sleep(400);
    const sAfter = playerIn(A, players.Bob.id).score;
    check(sAfter - sBefore <= 5, 'Score does not jump after forged messages', { sBefore, sAfter });
    check(sAfter === bobExpected(), 'Bob score equals sum of server pickup events minus drops', { sAfter, expected: bobExpected() });
    check(A.gameEnd === null, 'Forged game_end is ignored');
  });

  await step('Malformed and unknown messages do not crash the server', async () => {
    players.Bob.ws.sendRaw('this is not json{{{');
    players.Bob.ws.sendRaw(JSON.stringify(null));
    players.Bob.ws.sendRaw(JSON.stringify([1, 2, 3]));
    players.Bob.ws.sendRaw(JSON.stringify({ type: 'nonsense', a: 1 }));
    players.Bob.ws.sendRaw(JSON.stringify({ type: 42 }));
    players.Bob.send({ type: 'ping', t: 12345 });
    await waitUntil(() => players.Bob.pongs.some((p) => p.t === 12345), 2000, 'pong');
    check(true, 'Server answers ping after junk input');
    const h = JSON.parse((await httpGet(BASE + '/health')).body);
    check(h.status === 'ok' && h.phase === 'playing', 'Server is healthy and match still running', h);
  });

  let auto = null;
  let autoRound = 0;
  const startAutopilot = () => {
    if (auto) return;
    autoRound++;
    auto = setInterval(() => {
      for (const c of Object.values(players)) {
        if (!c.ws || c.ws.closed || !c.id) continue;
        const st = c.lastState;
        if (!st || st.phase !== 'playing') continue;
        const me = st.p.find((r) => r[0] === c.id);
        if (!me) continue;
        let best = null;
        let bd = 1e9;
        for (const g of st.g) {
          const d = Math.hypot(g[1] - me[1], g[2] - me[2]);
          if (d < bd) { bd = d; best = g; }
        }
        let dx = 0;
        let dy = 0;
        let dash = false;
        if (best) {
          const l = bd || 1;
          dx = (best[1] - me[1]) / l;
          dy = (best[2] - me[2]) / l;
        }
        // Carol hunts Bob with dashes so the hit path runs in a real match.
        if (autoRound === 1 && c === players.Carol) {
          const bob = st.p.find((r) => r[0] === players.Bob.id);
          if (bob) {
            const d = Math.hypot(bob[1] - me[1], bob[2] - me[2]);
            if (d < 170 && d > 5) {
              dx = (bob[1] - me[1]) / d;
              dy = (bob[2] - me[2]) / d;
              if ((me[3] & 9) === 9) dash = true;
            }
          }
        }
        c.send({ type: 'input', x: dx, y: dy, dash });
      }
    }, 90);
  };
  const stopAutopilot = () => {
    if (auto) { clearInterval(auto); auto = null; }
    for (const c of Object.values(players)) {
      if (c.ws && !c.ws.closed && c.id) { try { c.send({ type: 'input', x: 0, y: 0 }); } catch (e) { /* ignore */ } }
    }
  };

  let eveToken = null;
  await step('A dropped player is frozen, kept, and can reconnect with the token', async () => {
    startAutopilot();
    const eve = players.Eve;
    eveToken = eve.token;
    eve.ws.close();
    await waitUntil(() => A.lobby.players.find((p) => p.name === 'Eve').connected === false, 3000, 'Eve disconnected flag');
    check(true, 'Host sees Eve as disconnected');
    await waitUntil(() => (playerIn(A, eve.id).flags & 4) === 0, 2000, 'Eve frozen in game');
    check((playerIn(A, eve.id).flags & 4) === 0, 'Eve is marked disconnected in the match state');
    check(A.notices.some((n) => n.kind === 'disconnect' && /Eve/.test(n.text)), 'Disconnect notice was broadcast');
    // Reconnect from a new socket.
    const ws2 = new TestWS(WSURL);
    await ws2.connect();
    eve.attach(ws2);
    eve.welcome = null;
    eve.send({ type: 'join', name: 'Eve', token: eveToken });
    await waitUntil(() => eve.welcome, 2000, 'welcome after reconnect');
    check(eve.welcome.you.id === eve.id, 'Reconnect restores the same player id');
    check(eve.welcome.game && eve.welcome.game.mapId === 'maze', 'Reconnect during a match returns the map info', eve.welcome.game);
    await waitUntil(() => (playerIn(A, eve.id).flags & 4) !== 0, 2000, 'Eve active again');
    check((playerIn(A, eve.id).flags & 4) !== 0, 'Reconnected Eve is active in the match again');
    check(A.notices.some((n) => n.kind === 'reconnect' && /Eve/.test(n.text)), 'Reconnect notice was broadcast');
    // A token stolen by a parallel connection replaces the old socket.
    const ws3 = new TestWS(WSURL);
    await ws3.connect();
    const oldClosed = new Promise((resolve) => ws2.on('close', () => resolve(true)));
    const dup = makeClient('EveDup');
    dup.attach(ws3);
    dup.send({ type: 'join', name: 'Eve', token: eveToken });
    await waitUntil(() => dup.welcome, 2000, 'dup welcome');
    await oldClosed;
    check(dup.welcome.you.id === eve.id, 'Same token from a new socket takes over the session');
    players.Eve = dup;
    dup.ws.close();
    // Put Eve back in for the rest of the match.
    const ws4 = new TestWS(WSURL);
    await ws4.connect();
    const back = makeClient('Eve');
    back.attach(ws4);
    back.send({ type: 'join', name: 'Eve', token: eveToken });
    await waitUntil(() => back.welcome, 2000, 'back welcome');
    players.Eve = back;
    await waitUntil(() => (playerIn(A, eve.id).flags & 4) !== 0, 2000, 'Eve active again 2');
    check(true, 'Eve is back in the match');
  });

  await step('Host disconnect: game continues and host role moves to the next player', async () => {
    A.ws.close();
    await waitUntil(() => players.Bob.notices.some((n) => n.kind === 'disconnect' && /Alice/.test(n.text)), 3000, 'Alice disconnect notice');
    check(true, 'Players are told the host lost connection');
    const t = Date.now();
    await waitUntil(() => players.Bob.notices.some((n) => n.kind === 'host' && /Bob/.test(n.text)), 18000, 'host transfer');
    const waited = Date.now() - t;
    check(waited >= 14000, 'Host transfer waits a grace period for reconnects', waited);
    check(players.Bob.lobby.hostId === players.Bob.id, 'Bob is the new host');
    await waitUntil(() => players.Carol.lobby.hostId === players.Bob.id, 2000, 'Carol sees Bob as host');
    check(true, 'All clients see the new host');
    await waitUntil(() => players.Bob.lobby.phase === 'playing', 2000, 'match still running');
    check(true, 'Match continued after the host left');
  });

  await step('Match ends with consistent results', async () => {
    await waitUntil(() => players.Bob.gameEnd, 70000, 'game_end');
    stopAutopilot();
    const res = players.Bob.gameEnd.results;
    check(Array.isArray(res) && res.length === 8, 'Results include all 8 players', res && res.length);
    // Bob stayed connected for the whole match, so his event stream is complete.
    const ev = players.Bob.events;
    const pickups = ev.filter((e) => e.t === 'pickup');
    check(pickups.length >= 10, 'Autopilot players collected gems (pickup events)', pickups.length);
    check(ev.some((e) => e.t === 'gold'), 'A golden gem spawned during the match');
    check(ev.some((e) => e.t === 'dash'), 'Dash events were broadcast');
    check(res[0].score > 0, 'Winner has a positive score', res[0].score);
    console.log('    Events seen by Bob: ' + pickups.length + ' pickups, ' + ev.filter((e) => e.t === 'hit').length + ' hits, ' + ev.filter((e) => e.t === 'dash').length + ' dashes');
    let sorted = true;
    for (let i = 1; i < res.length; i++) if (res[i - 1].score < res[i].score) sorted = false;
    check(sorted, 'Results are sorted by score (high to low)');
    check(res[0].rank === 1, 'Winner has rank 1');
    const top = res.filter((r) => r.score === res[0].score);
    check(top.every((r) => r.rank === 1), 'Tied players share rank 1', top);
    let consistent = true;
    for (const r of res) {
      const expected = players.Bob.scores[r.id] || 0;
      if (r.score !== expected) { consistent = false; console.log('    mismatch', r.name, r.score, expected); }
    }
    check(consistent, 'Every final score equals the sum of server pickup events minus drops');
    check(res.every((r) => Number.isInteger(r.score) && r.score >= 0), 'Scores are non-negative integers');
    check(players.Bob.lobby.phase === 'results', 'Lobby is in results phase');
    await waitUntil(() => players.Carol.gameEnd, 2000, 'game_end Carol');
    check(JSON.stringify(players.Carol.gameEnd.results) === JSON.stringify(res), 'All clients get the same results');
    await waitUntil(() => players.Bob.lobby.phase === 'results', 2000, 'lobby results');
    check(players.Bob.lobby.players.find((p) => p.connected && !p.host).ready === false, 'Ready flags reset after a match');
    console.log('    Winner: ' + res[0].name + ' with ' + res[0].score + ' gems');
  });

  await step('Host restarts the match (Play Again)', async () => {
    const prev = players.Bob.gameStart;
    players.Carol.send({ type: 'restart' });
    await waitUntil(() => players.Carol.errors.some((e) => e.code === 'NOT_HOST' && /restart/i.test(e.message)), 2000, 'NOT_HOST restart');
    check(true, 'Non-host cannot restart');
    players.Bob.send({ type: 'restart' });
    await waitUntil(() => players.Bob.gameStart !== prev && players.Carol.gameStart !== prev, 3000, 'new game_start');
    check(players.Bob.lobby.phase === 'playing', 'Restart enters playing phase');
    check(players.Bob.gameStart.players.length === 7, 'Restart includes the 7 connected players (Alice is gone)', players.Bob.gameStart.players.length);
    check(players.Bob.gameStart.players.every((p) => p.id !== players.Bob.welcome.you.id || p.name === 'Bob'), 'New host plays in the match');
    await waitUntil(() => players.Bob.lastState && players.Bob.lastState.phase === 'playing', 6000, 'match 2 live');
    check(true, 'Match 2 goes live after countdown');
  });

  await step('A player can leave during a match', async () => {
    const dave = players.Dave;
    const closed = new Promise((resolve) => dave.ws.on('close', () => resolve(true)));
    dave.send({ type: 'leave' });
    await closed;
    await waitUntil(() => players.Bob.notices.some((n) => n.kind === 'leave' && /Dave/.test(n.text)), 2000, 'leave notice');
    check(true, 'Leave notice is broadcast');
    await waitUntil(() => players.Bob.lobby.players.length === 6, 2000, 'lobby 6 players');
    check(players.Bob.lobby.players.length === 6, 'Lobby list drops the player');
    await waitUntil(() => players.Bob.lastState.p.length === 6, 2000, 'state 6 players');
    check(players.Bob.lastState.p.length === 6, 'Match state drops the player');
    // Dave can join again after leaving.
    const again = await openClient('Dave2');
    again.send({ type: 'join', name: 'Dave' });
    await waitUntil(() => again.errors.length > 0, 2000, 'MATCH_IN_PROGRESS');
    check(again.errors[0].code === 'MATCH_IN_PROGRESS', 'New players cannot join mid-match', again.errors[0]);
    again.ws.close();
  });

  await step('Second match ends, host returns to lobby, ready resets', async () => {
    await waitUntil(() => players.Bob.gameEnd, 70000, 'game_end 2');
    check(players.Bob.gameEnd.results.length === 6, 'Second results cover the 6 players that stayed', players.Bob.gameEnd.results.length);
    await sleep(300);
    players.Bob.send({ type: 'toLobby' });
    await waitUntil(() => players.Bob.lobby.phase === 'lobby' && players.Carol.lobby.phase === 'lobby', 2000, 'back in lobby');
    check(true, 'Return to Lobby brings everyone back');
    check(players.Bob.lobby.players.find((p) => p.host).ready === true, 'Host is ready in lobby');
    check(players.Bob.lobby.players.filter((p) => !p.host).every((p) => p.ready === false), 'Other players are not ready');
    players.Bob.send({ type: 'start' });
    await waitUntil(() => players.Bob.errors.some((e) => e.code === 'NOT_ALL_READY'), 2000, 'NOT_ALL_READY after return');
    check(true, 'Start is blocked again until players ready up');
  });

  await step('Host explicit leave hands over the lobby; last player leaving closes it', async () => {
    const bobId = players.Bob.id;
    players.Bob.send({ type: 'leave' });
    await waitUntil(() => players.Carol.lobby.hostId !== bobId && players.Carol.lobby.hostId, 2000, 'new host after leave');
    check(players.Carol.lobby.hostId === players.Carol.id, 'Carol becomes host when Bob leaves the lobby');
    check(players.Carol.lobby.players.length === 5, 'Lobby has 5 players left', players.Carol.lobby.players.length);
    // Remaining players leave; the lobby should close.
    for (const n of ['Carol', 'Eve', 'Frank', 'Gina', 'Hank']) {
      if (players[n] && players[n].ws && !players[n].ws.closed) players[n].send({ type: 'leave' });
      await sleep(80);
    }
    await sleep(400);
    const info = JSON.parse((await httpGet(BASE + '/api/info')).body);
    check(info.phase === 'idle' && info.hostOpen === false, 'Server is idle again after everyone left', info);
    const N = await openClient('Late');
    N.send({ type: 'join', name: 'Late' });
    await waitUntil(() => N.errors.length > 0, 2000, 'NO_LOBBY again');
    check(N.errors[0].code === 'NO_LOBBY', 'Joining an empty server gives NO_LOBBY', N.errors[0]);
    N.ws.close();
    // A new host can open a fresh lobby.
    const H = await openClient('NewHost');
    H.send({ type: 'host', name: 'NewHost' });
    await waitUntil(() => H.welcome && H.lobby.phase === 'lobby', 2000, 'new lobby');
    check(H.lobby.settings.map === 'pillars' && H.lobby.settings.duration === 120, 'New lobby starts with default settings', H.lobby.settings);
    H.send({ type: 'leave' });
    H.ws.close();
    await sleep(200);
  });

  await step('Server shut down cleanly', async () => {
    const h = JSON.parse((await httpGet(BASE + '/health')).body);
    check(h.status === 'ok', 'Health still ok at the end');
  });
}

main()
  .catch((err) => {
    failed++;
    failures.push('fatal: ' + (err && err.stack ? err.stack : err));
    console.log('\nFATAL: ' + (err && err.stack ? err.stack : err));
  })
  .finally(async () => {
    await sleep(200);
    if (server) {
      try { server.kill(); } catch (e) { /* ignore */ }
    }
    console.log('\n==============================================');
    console.log('  RESULT: ' + passed + ' passed, ' + failed + ' failed');
    if (failures.length) {
      console.log('  Failures:');
      for (const f of failures) console.log('   - ' + f);
    }
    console.log('==============================================');
    await sleep(150);
    process.exit(failed ? 1 : 0);
  });
