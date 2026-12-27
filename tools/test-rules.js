'use strict';
// Deterministic rules test for the authoritative game simulation (server/game.js).
// Places players at known spots, steps the simulation and checks every rule.
// Run: node tools/test-rules.js

const { Game, R } = require('../server/game');
const { MAPS } = require('../server/maps');

const MAP = MAPS[0]; // Neon Square: pillars at 220..320 / 680..780 x 200..300 / 420..520 and centre 450..550 x 310..410
const STEP = 1 / 60;

let passed = 0;
let failed = 0;
const failures = [];

function check(cond, label, extra) {
  if (cond) { passed++; console.log('  PASS  ' + label); }
  else { failed++; failures.push(label); console.log('  FAIL  ' + label + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}

function newGame(ids, duration = 60) {
  const players = ids.map((id) => ({ id, name: id.toUpperCase(), color: '#ff0000' }));
  const g = new Game(MAP, { duration }, players);
  // Skip the countdown.
  g.countdown = 0.001;
  g.step(STEP);
  if (g.phase !== 'playing') throw new Error('game did not enter playing phase');
  g.gems.length = 0; // clear random gems for deterministic tests
  g.gemTimer = 9999;
  g.goldTimer = 9999;
  g.events.length = 0;
  return g;
}

function place(g, id, x, y) {
  const p = g.players.get(id);
  p.x = x; p.y = y; p.kvx = 0; p.kvy = 0; p.inputX = 0; p.inputY = 0;
  return p;
}

function eventsOf(g, type) { return g.events.filter((e) => e.t === type); }

function freeSpot(g) {
  // centre-left open floor, away from pillars
  return { x: 380, y: 360 };
}

console.log('\n[Dash hit, stun, knockback and gem drop]');
{
  const g = newGame(['a', 'b']);
  const a = place(g, 'a', 380, 360);
  const b = place(g, 'b', 430, 360); // 50 units apart, hit range is 2R+6 = 54
  b.score = 10;
  g.setInput('a', 1, 0, true);
  check(a.dashing === true, 'Dash starts immediately when ready');
  g.step(STEP);
  const hits = eventsOf(g, 'hit');
  check(hits.length === 1 && hits[0].a === 'a' && hits[0].b === 'b', 'Dash into a rival registers a hit event', hits);
  check(hits[0] && hits[0].drop === 4, 'Victim drops 40% of gems (10 -> drop 4)', hits[0]);
  check(b.score === 6, 'Victim score is reduced by the drop', b.score);
  // Dropped gems can land next to the attacker and be picked up in the same step.
  const grabbed = eventsOf(g, 'pickup').filter((e) => e.id === 'a').length;
  check(g.gems.length + grabbed === 4, 'All 4 dropped gems exist (on the floor or already grabbed by the attacker)', { floor: g.gems.length, grabbed });
  check(g.gems.every((gem) => Math.hypot(gem.x - b.x, gem.y - b.y) < 140 && gem.value === 1), 'Dropped gems are 1-point gems near the victim');
  check(b.stun > 0, 'Victim is stunned', b.stun);
  check(a.dashing === false, 'Attacker dash ends on hit');
  check(b.kvx > 100, 'Victim is knocked away from the attacker', b.kvx);
  // Stunned player cannot control movement (move the attacker far away first).
  place(g, 'a', 100, 100);
  place(g, 'b', 380, 360);
  b.kvx = 0; b.kvy = 0; b.stun = 0.5;
  const bx0 = b.x;
  g.setInput('b', -1, 0, false);
  g.step(STEP);
  check(Math.abs(b.x - bx0) < 0.001, 'Stunned player cannot move', { bx0, x: b.x });
  // Small scores: drop at least 1, never more than the score.
  const g2 = newGame(['a', 'b']);
  place(g2, 'a', 380, 360);
  const b2 = place(g2, 'b', 430, 360);
  b2.score = 1;
  g2.setInput('a', 1, 0, true);
  g2.step(STEP);
  const grabbed2 = eventsOf(g2, 'pickup').filter((e) => e.id === 'a').length;
  check(b2.score === 0 && g2.gems.length + grabbed2 === 1, 'A 1-gem player drops exactly 1 gem', { score: b2.score, floor: g2.gems.length, grabbed: grabbed2 });
  const g3 = newGame(['a', 'b']);
  place(g3, 'a', 380, 360);
  const b3 = place(g3, 'b', 430, 360);
  b3.score = 40;
  g3.setInput('a', 1, 0, true);
  g3.step(STEP);
  const grabbed3 = eventsOf(g3, 'pickup').filter((e) => e.id === 'a').length;
  check(b3.score === 32 && g3.gems.length + grabbed3 === 8, 'Large scores drop at most 8 gems', { score: b3.score, floor: g3.gems.length, grabbed: grabbed3 });
  check(eventsOf(g3, 'hit')[0].drop === 8, 'Hit event reports the capped drop of 8', eventsOf(g3, 'hit')[0]);
  const g4 = newGame(['a', 'b']);
  place(g4, 'a', 380, 360);
  const b4 = place(g4, 'b', 430, 360);
  b4.score = 0;
  g4.setInput('a', 1, 0, true);
  g4.step(STEP);
  check(b4.score === 0 && g4.gems.length === 0 && eventsOf(g4, 'hit').length === 1, 'A player with 0 gems drops nothing but is still stunned', { score: b4.score, gems: g4.gems.length });
  check(b4.stun > 0.5, 'Stun lasts about 0.65 s', b4.stun);
}

console.log('\n[Dash cooldown and one-hit-per-dash]');
{
  const g = newGame(['a', 'b']);
  place(g, 'a', 100, 100);
  place(g, 'b', 900, 650);
  g.setInput('a', 1, 0, true);
  g.step(STEP);
  check(eventsOf(g, 'dash').length === 1, 'First dash accepted');
  for (let i = 0; i < 10; i++) { g.setInput('a', 1, 0, true); g.step(STEP); }
  check(eventsOf(g, 'dash').length === 1, 'Dash requests during cooldown are ignored', eventsOf(g, 'dash').length);
  // run until cooldown is over (2 s total)
  for (let i = 0; i < 130; i++) g.step(STEP);
  g.setInput('a', 1, 0, true);
  check(eventsOf(g, 'dash').length === 2, 'Dash accepted again after 2 s', eventsOf(g, 'dash').length);
  // One dash cannot hit the same player twice.
  const g2 = newGame(['a', 'b', 'c']);
  const a2 = place(g2, 'a', 380, 360);
  place(g2, 'b', 425, 360);
  place(g2, 'c', 435, 360);
  g2.setInput('a', 1, 0, true);
  g2.step(STEP);
  check(eventsOf(g2, 'hit').length <= 1, 'One dash produces at most one hit on the same target', eventsOf(g2, 'hit').length);
  void a2;
}

console.log('\n[Gems: pickup, golden gem value, expiry]');
{
  const g = newGame(['a']);
  const a = place(g, 'a', 380, 360);
  g.gems.push({ id: 901, x: 385, y: 362, value: 1, gold: false, ttl: 0, maxTtl: 0 });
  g.step(STEP);
  check(a.score === 1 && g.gems.length === 0, 'Touching a blue gem gives +1 and removes it', { score: a.score });
  const pk = eventsOf(g, 'pickup');
  check(pk.length === 1 && pk[0].id === 'a' && pk[0].v === 1 && pk[0].gold === false, 'Pickup event describes the gem', pk);
  g.gems.push({ id: 902, x: 385, y: 362, value: 5, gold: true, ttl: 5, maxTtl: 9 });
  g.step(STEP);
  check(a.score === 6, 'Golden gem gives +5', a.score);
  check(eventsOf(g, 'pickup').some((e) => e.gold === true && e.v === 5), 'Golden pickup event is flagged');
  // A stunned player cannot pick up gems.
  a.stun = 0.5;
  g.gems.push({ id: 903, x: 385, y: 362, value: 1, gold: false, ttl: 0, maxTtl: 0 });
  g.step(STEP);
  check(a.score === 6 && g.gems.length === 1, 'Stunned player cannot pick up gems', { score: a.score, gems: g.gems.length });
  a.stun = 0;
  // Golden gem expires.
  g.gems.length = 0;
  g.gems.push({ id: 904, x: 200, y: 600, value: 5, gold: true, ttl: 0.01, maxTtl: 9 });
  g.step(STEP);
  check(g.gems.length === 0 && eventsOf(g, 'gemgone').length === 1, 'Golden gem disappears when its time runs out');
  // Spawner keeps the field filled and golden gems appear on schedule.
  const g2 = newGame(['a']);
  place(g2, 'a', 100, 100);
  g2.gemTimer = 0; g2.goldTimer = 0.5;
  g2.step(STEP);
  check(g2.gems.filter((x) => !x.gold).length === 1, 'Blue gem spawns when the timer allows');
  for (let i = 0; i < 40; i++) g2.step(STEP);
  const gold = g2.gems.filter((x) => x.gold);
  check(gold.length === 1 && gold[0].value === 5, 'Golden gem spawns on schedule', gold.length);
  check(eventsOf(g2, 'gold').length === 1, 'Golden gem spawn event is broadcast');
  for (let i = 0; i < 120; i++) g2.step(STEP);
  check(g2.gems.filter((x) => !x.gold).length <= 14, 'Blue gems never exceed the field limit of 14', g2.gems.filter((x) => !x.gold).length);
  check(g2.gems.every((x) => x.x >= 20 && x.x <= MAP.w - 20 && x.y >= 20 && x.y <= MAP.h - 20), 'All gems spawn inside the arena');
  const insideObstacle = g2.gems.some((x) => g2.blocked(x.x, x.y, 8));
  check(!insideObstacle, 'No gem spawns inside an obstacle');
}

console.log('\n[Walls and obstacles]');
{
  const g = newGame(['a']);
  const a = place(g, 'a', MAP.w - R - 2, 360);
  g.setInput('a', 1, 0, false);
  for (let i = 0; i < 30; i++) g.step(STEP);
  check(Math.abs(a.x - (MAP.w - R)) < 0.5, 'Player is stopped by the right wall at x = w - R', a.x);
  check(a.y >= R && a.y <= MAP.h - R, 'Player stays inside the arena vertically', a.y);
  // Dash into a pillar ends the dash.
  const g2 = newGame(['a']);
  const p = place(g2, 'a', 240, 150); // above the pillar at 220..320 x 200..300
  g2.setInput('a', 0, 1, true);
  g2.step(STEP);
  check(p.dashing === true, 'Dash downwards toward the pillar starts');
  for (let i = 0; i < 30 && p.dashing; i++) g2.step(STEP);
  check(p.dashing === false, 'Dashing into an obstacle ends the dash', { dashing: p.dashing, y: p.y });
  check(p.y <= 200 - R + 0.5, 'Player is pushed out of the pillar (stops above y=200)', p.y);
  // Walking into a pillar never lets a player inside it.
  const g3 = newGame(['a']);
  const q = place(g3, 'a', 240, 150);
  g3.setInput('a', 0, 1, false);
  for (let i = 0; i < 180; i++) g3.step(STEP);
  const inside = g3.blocked(q.x, q.y, R - 1);
  check(!inside, 'Walking into a pillar for 3 s cannot enter it', { x: q.x, y: q.y });
  const stuck = g3.map.obstacles.some((o) => q.x > o.x && q.x < o.x + o.w && q.y > o.y && q.y < o.y + o.h);
  check(!stuck, 'Player centre is never inside an obstacle');
}

console.log('\n[Input limits and movement speed]');
{
  const g = newGame(['a', 'b']);
  const a = place(g, 'a', 380, 620);
  g.setInput('a', 0, -1, false);
  const y0 = a.y;
  for (let i = 0; i < 30; i++) g.step(STEP);
  const dist = Math.abs(y0 - a.y);
  check(Math.abs(dist - 330 * 0.5) < 25, 'Normal speed is about 330 units per second', dist.toFixed(1));
  // Diagonal movement is not faster.
  const g2 = newGame(['a']);
  const p = place(g2, 'a', 380, 620);
  g2.setInput('a', 0.7071, -0.7071, false);
  for (let i = 0; i < 30; i++) g2.step(STEP);
  const d2 = Math.hypot(p.x - 380, p.y - 620);
  check(Math.abs(d2 - 165) < 12, 'Diagonal movement has the same speed', d2.toFixed(1));
  // Dash covers about 176 units at 980 u/s for 0.18 s (open floor along the bottom).
  const g3 = newGame(['a']);
  const q = place(g3, 'a', 100, 660);
  g3.setInput('a', 1, 0, true);
  g3.setInput('a', 0, 0, false); // release the stick: only the dash should move the player
  for (let i = 0; i < 20; i++) g3.step(STEP);
  check(Math.abs(q.x - (100 + 980 * 0.18)) < 20, 'Dash covers about 176 units', (q.x - 100).toFixed(1));
  const dashEnd = q.x;
  g3.step(STEP);
  check(q.x === dashEnd, 'Player stops when the dash ends and there is no input', { dashEnd, x: q.x });
}

console.log('\n[Timer and results]');
{
  const g = newGame(['a', 'b', 'c'], 60);
  place(g, 'a', 380, 360);
  place(g, 'b', 395, 360);
  place(g, 'c', 410, 360);
  g.players.get('a').score = 7;
  g.players.get('b').score = 7;
  g.players.get('c').score = 2;
  g.time = 0.01;
  g.step(STEP);
  check(g.phase === 'ended', 'Match ends when the timer reaches zero');
  check(eventsOf(g, 'end').length === 1, 'End event is emitted');
  const res = g.results();
  check(res.length === 3 && res[0].score === 7 && res[1].score === 7 && res[2].score === 2, 'Results are sorted by score', res.map((r) => r.score));
  check(res[0].rank === 1 && res[1].rank === 1 && res[2].rank === 3, 'Tied players share rank 1, next player is rank 3', res.map((r) => r.rank));
  const before = JSON.stringify(res);
  for (let i = 0; i < 30; i++) g.step(STEP);
  check(JSON.stringify(g.results()) === before, 'Simulation stops after the match ends');
  // Countdown blocks play and emits "go".
  const g2 = new Game(MAP, { duration: 60 }, [{ id: 'a', name: 'A', color: '#fff' }]);
  const p = g2.players.get('a');
  const x0 = p.x;
  g2.setInput('a', 1, 0, true);
  for (let i = 0; i < 60; i++) g2.step(STEP);
  check(x0 === p.x && !g2.events.some((e) => e.t === 'dash'), 'No movement or dash during the countdown');
  for (let i = 0; i < 130; i++) g2.step(STEP);
  check(g2.phase === 'playing' && g2.events.some((e) => e.t === 'go'), 'Countdown ends after about 3 s with a "go" event', g2.phase);
}

console.log('\n[Disconnected player in a match]');
{
  const g = newGame(['a', 'b']);
  const a = place(g, 'a', 380, 360);
  const b = place(g, 'b', 430, 360);
  g.setConnected('a', false);
  g.setInput('a', -1, 0, true);
  place(g, 'b', 380, 360);
  let hit = false;
  for (let i = 0; i < 10; i++) { g.step(STEP); if (eventsOf(g, 'hit').length) hit = true; }
  check(!hit, 'A disconnected player cannot dash or hit');
  check(a.x === 380 && a.y === 360, 'A disconnected player stays frozen in place', { x: a.x, y: a.y });
  g.setConnected('a', true);
  g.setInput('a', 1, 0, true);
  g.step(STEP);
  check(eventsOf(g, 'dash').length === 1, 'A reconnected player can act again');
  void b;
  const snap = g.snapshot();
  const rowA = snap.p.find((r) => r[0] === 'a');
  check(rowA && (rowA[3] & 4) !== 0, 'Snapshot flags mark the connected player as active (bit 4)');
  g.setConnected('a', false);
  const snap2 = g.snapshot();
  check((snap2.p.find((r) => r[0] === 'a')[3] & 4) === 0, 'Snapshot flags clear bit 4 for a disconnected player');
  g.removePlayer('b');
  check(g.snapshot().p.length === 1, 'Removed player disappears from snapshots');
  void freeSpot;
}

console.log('\n[Map sanity: spawn points and arena bounds]');
{
  for (const map of MAPS) {
    const players = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'].map((id) => ({ id, name: id, color: '#fff' }));
    const g = new Game(map, { duration: 60 }, players);
    let ok = true;
    let minDist = 1e9;
    const pts = [];
    for (const p of g.players.values()) {
      if (p.x < R || p.x > map.w - R || p.y < R || p.y > map.h - R) ok = false;
      for (const o of map.obstacles) {
        const cx = Math.max(o.x, Math.min(p.x, o.x + o.w));
        const cy = Math.max(o.y, Math.min(p.y, o.y + o.h));
        if (Math.hypot(p.x - cx, p.y - cy) < R - 0.5) ok = false;
      }
      for (const q of pts) minDist = Math.min(minDist, Math.hypot(p.x - q.x, p.y - q.y));
      pts.push(p);
    }
    check(ok, map.name + ': all 8 spawn points are free of obstacles and inside the arena');
    check(minDist > R * 2, map.name + ': spawn points are spread apart', minDist.toFixed(0));
    let allFree = true;
    for (let i = 0; i < 300; i++) {
      g.gemTimer = 0;
      g.step(STEP);
    }
    for (const gem of g.gems) {
      if (g.blocked(gem.x, gem.y, 10)) allFree = false;
      if (gem.x < 10 || gem.x > map.w - 10 || gem.y < 10 || gem.y > map.h - 10) allFree = false;
    }
    check(allFree, map.name + ': 300 spawned gems all land on free floor');
  }
}

console.log('\n==============================================');
console.log('  RULES RESULT: ' + passed + ' passed, ' + failed + ' failed');
if (failures.length) {
  console.log('  Failures:');
  for (const f of failures) console.log('   - ' + f);
}
console.log('==============================================');
process.exit(failed ? 1 : 0);
