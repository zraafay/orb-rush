'use strict';
// Authoritative match simulation. Runs only on the host server.
// Clients send movement input and dash requests; score, positions, hits,
// drops and the timer are all decided here.

const R = 24;                 // player radius
const SPEED = 330;            // normal speed, units per second
const DASH_SPEED = 980;
const DASH_TIME = 0.18;
const DASH_CD = 2.0;          // seconds between dashes
const STUN_TIME = 0.65;
const KNOCK_SPEED = 640;
const KNOCK_DECAY = 6.5;
const MAX_GEMS = 14;
const GEM_SPAWN_EVERY = 0.75;
const GOLD_EVERY = 18;        // golden gem appears every N seconds
const GOLD_VALUE = 5;
const GOLD_TTL = 9;
const PICKUP_R = R + 16;
const DROP_FRACTION = 0.4;    // share of gems a hit player drops
const MAX_DROP = 8;
const DURATIONS = [60, 90, 120, 180];
const COUNTDOWN = 3;

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

// Push a circle out of a rectangle. Returns true when they overlapped.
function circleRect(p, r, o) {
  const cx = clamp(p.x, o.x, o.x + o.w);
  const cy = clamp(p.y, o.y, o.y + o.h);
  const dx = p.x - cx;
  const dy = p.y - cy;
  const d2 = dx * dx + dy * dy;
  if (d2 >= r * r) return false;
  if (d2 > 0.0001) {
    const d = Math.sqrt(d2);
    const push = r - d;
    p.x += (dx / d) * push;
    p.y += (dy / d) * push;
  } else {
    // circle center is inside the rectangle: leave through the nearest side
    const left = p.x - o.x;
    const right = o.x + o.w - p.x;
    const top = p.y - o.y;
    const bottom = o.y + o.h - p.y;
    const m = Math.min(left, right, top, bottom);
    if (m === left) p.x = o.x - r;
    else if (m === right) p.x = o.x + o.w + r;
    else if (m === top) p.y = o.y - r;
    else p.y = o.y + o.h + r;
  }
  return true;
}

function computeSpawns(map) {
  const out = [];
  const cx = map.w / 2;
  const cy = map.h / 2;
  const rx = map.w / 2 - 90;
  const ry = map.h / 2 - 80;
  for (let i = 0; i < 8; i++) {
    const a = -Math.PI / 2 + i * (Math.PI / 4);
    const p = { x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry };
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      for (const o of map.obstacles) if (circleRect(p, R + 6, o)) moved = true;
      if (!moved) break;
    }
    p.x = clamp(p.x, R + 10, map.w - R - 10);
    p.y = clamp(p.y, R + 10, map.h - R - 10);
    out.push(p);
  }
  return out;
}

class Game {
  constructor(map, settings, playerInfos) {
    this.map = map;
    this.settings = { map: map.id, duration: settings.duration };
    this.phase = 'countdown'; // countdown | playing | ended
    this.countdown = COUNTDOWN;
    this.time = settings.duration;
    this.gems = [];
    this.nextGemId = 1;
    this.events = [];
    this.eventSeq = 0;
    this.tickCount = 0;
    this.gemTimer = 0.3;
    this.goldTimer = 10;
    this.players = new Map();

    const spawns = computeSpawns(map);
    playerInfos.forEach((info, i) => {
      const sp = spawns[i % spawns.length];
      this.players.set(info.id, {
        id: info.id,
        name: info.name,
        color: info.color,
        x: sp.x,
        y: sp.y,
        inputX: 0,
        inputY: 0,
        fx: 0,
        fy: -1,          // facing direction (used when dashing without input)
        dashDirX: 0,
        dashDirY: -1,
        dashing: false,
        dashT: 0,
        dashCd: 0,
        hit: null,       // Set of player ids already hit by the current dash
        stun: 0,
        kvx: 0,
        kvy: 0,
        score: 0,
        connected: true,
      });
    });
    for (let i = 0; i < 6; i++) this.spawnGem(false);
  }

  event(t, data) {
    this.eventSeq++;
    this.events.push(Object.assign({ s: this.eventSeq, t }, data || {}));
  }

  // x, y are already validated and clamped to [-1, 1] by the server.
  setInput(id, x, y, dash) {
    const p = this.players.get(id);
    if (!p) return;
    p.inputX = x;
    p.inputY = y;
    if (!dash) return;
    if (this.phase !== 'playing' || !p.connected) return;
    if (p.stun > 0 || p.dashCd > 0 || p.dashing) return;
    let dx = x;
    let dy = y;
    let len = Math.hypot(dx, dy);
    if (len < 0.2) {
      dx = p.fx;
      dy = p.fy;
      len = Math.hypot(dx, dy) || 1;
    }
    p.dashDirX = dx / len;
    p.dashDirY = dy / len;
    p.fx = p.dashDirX;
    p.fy = p.dashDirY;
    p.dashing = true;
    p.dashT = DASH_TIME;
    p.dashCd = DASH_CD;
    p.hit = new Set();
    this.event('dash', { id: p.id, x: Math.round(p.x), y: Math.round(p.y) });
  }

  setConnected(id, on) {
    const p = this.players.get(id);
    if (!p) return;
    p.connected = !!on;
    if (!on) {
      p.dashing = false;
      p.dashT = 0;
      p.hit = null;
      p.kvx = 0;
      p.kvy = 0;
      p.inputX = 0;
      p.inputY = 0;
    }
  }

  removePlayer(id) {
    this.players.delete(id);
  }

  blocked(x, y, r) {
    for (const o of this.map.obstacles) {
      const cx = clamp(x, o.x, o.x + o.w);
      const cy = clamp(y, o.y, o.y + o.h);
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy < r * r) return true;
    }
    return false;
  }

  findFreeSpot(r) {
    const map = this.map;
    const m = 46;
    let fallback = null;
    for (let i = 0; i < 60; i++) {
      const x = m + Math.random() * (map.w - m * 2);
      const y = m + Math.random() * (map.h - m * 2);
      if (this.blocked(x, y, r)) continue;
      fallback = { x, y };
      let ok = true;
      for (const g of this.gems) {
        if (Math.hypot(g.x - x, g.y - y) < 90) { ok = false; break; }
      }
      if (ok) {
        for (const p of this.players.values()) {
          if (Math.hypot(p.x - x, p.y - y) < 80) { ok = false; break; }
        }
      }
      if (ok) return { x, y };
    }
    return fallback;
  }

  spawnGem(gold) {
    const pos = this.findFreeSpot(gold ? 14 : 16);
    if (!pos) return;
    if (gold) {
      this.gems.push({ id: this.nextGemId++, x: pos.x, y: pos.y, value: GOLD_VALUE, gold: true, ttl: GOLD_TTL, maxTtl: GOLD_TTL });
    } else {
      this.gems.push({ id: this.nextGemId++, x: pos.x, y: pos.y, value: 1, gold: false, ttl: 0, maxTtl: 0 });
    }
  }

  spawnDroppedGem(x, y) {
    const map = this.map;
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = 34 + Math.random() * 46;
      const gx = clamp(x + Math.cos(a) * d, 40, map.w - 40);
      const gy = clamp(y + Math.sin(a) * d, 40, map.h - 40);
      if (this.blocked(gx, gy, 16)) continue;
      this.gems.push({ id: this.nextGemId++, x: gx, y: gy, value: 1, gold: false, ttl: 0, maxTtl: 0 });
      return;
    }
    this.gems.push({ id: this.nextGemId++, x, y, value: 1, gold: false, ttl: 0, maxTtl: 0 });
  }

  collide(p) {
    const w = this.map.w;
    const h = this.map.h;
    let hit = false;
    if (p.x < R) { p.x = R; hit = true; if (p.kvx < 0) p.kvx = 0; }
    if (p.x > w - R) { p.x = w - R; hit = true; if (p.kvx > 0) p.kvx = 0; }
    if (p.y < R) { p.y = R; hit = true; if (p.kvy < 0) p.kvy = 0; }
    if (p.y > h - R) { p.y = h - R; hit = true; if (p.kvy > 0) p.kvy = 0; }
    for (const o of this.map.obstacles) {
      if (circleRect(p, R, o)) {
        hit = true;
        if (p.kvx !== 0 || p.kvy !== 0) { p.kvx *= 0.4; p.kvy *= 0.4; }
      }
    }
    return hit;
  }

  hitPlayer(a, b, dx, dy, d) {
    let nx = dx;
    let ny = dy;
    if (d < 0.001) { nx = a.dashDirX; ny = a.dashDirY; } else { nx /= d; ny /= d; }
    a.hit.add(b.id);
    a.dashing = false;
    a.dashT = 0;
    a.hit = null;
    a.kvx = -nx * 160;
    a.kvy = -ny * 160;

    b.stun = STUN_TIME;
    b.dashing = false;
    b.dashT = 0;
    b.hit = null;
    b.kvx = nx * KNOCK_SPEED;
    b.kvy = ny * KNOCK_SPEED;

    const drop = Math.min(b.score, MAX_DROP, Math.max(1, Math.round(b.score * DROP_FRACTION)));
    if (drop > 0) {
      b.score -= drop;
      for (let i = 0; i < drop; i++) this.spawnDroppedGem(b.x, b.y);
    }
    this.event('hit', { a: a.id, b: b.id, x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2), drop });
  }

  step(dt) {
    if (this.phase === 'ended') return;
    this.tickCount++;

    if (this.phase === 'countdown') {
      this.countdown -= dt;
      if (this.countdown <= 0) {
        this.countdown = 0;
        this.phase = 'playing';
        this.event('go', {});
      }
      return;
    }

    this.time -= dt;
    const map = this.map;

    // 1. movement
    for (const p of this.players.values()) {
      if (p.dashCd > 0) p.dashCd = Math.max(0, p.dashCd - dt);
      if (p.stun > 0) p.stun = Math.max(0, p.stun - dt);
      if (!p.connected) continue;

      if (p.stun <= 0) {
        if (p.dashing) {
          p.dashT -= dt;
          p.x += p.dashDirX * DASH_SPEED * dt;
          p.y += p.dashDirY * DASH_SPEED * dt;
          if (p.dashT <= 0) { p.dashing = false; p.hit = null; }
        } else {
          const len = Math.hypot(p.inputX, p.inputY);
          if (len > 0.05) {
            const nx = p.inputX / len;
            const ny = p.inputY / len;
            const mag = Math.min(1, len);
            p.x += nx * SPEED * mag * dt;
            p.y += ny * SPEED * mag * dt;
            p.fx = nx;
            p.fy = ny;
          }
        }
      }
      if (Math.abs(p.kvx) > 1 || Math.abs(p.kvy) > 1) {
        p.x += p.kvx * dt;
        p.y += p.kvy * dt;
        const k = Math.exp(-KNOCK_DECAY * dt);
        p.kvx *= k;
        p.kvy *= k;
      } else {
        p.kvx = 0;
        p.kvy = 0;
      }
    }

    // 2. walls and obstacles
    for (const p of this.players.values()) {
      const hit = this.collide(p);
      if (hit && p.dashing) { p.dashing = false; p.dashT = 0; p.hit = null; }
    }

    // 3. dash hits
    for (const a of this.players.values()) {
      if (!a.dashing || !a.connected) continue;
      for (const b of this.players.values()) {
        if (b === a || !b.connected || a.hit.has(b.id)) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d < R * 2 + 6) this.hitPlayer(a, b, dx, dy, d);
        if (!a.dashing) break;
      }
    }

    // 4. soft body separation
    const arr = [];
    for (const p of this.players.values()) if (p.connected) arr.push(p);
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const a = arr[i];
        const b = arr[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        const min = R * 2;
        if (d < min && d > 0.001) {
          const push = (min - d) / 2;
          const nx = dx / d;
          const ny = dy / d;
          a.x -= nx * push;
          a.y -= ny * push;
          b.x += nx * push;
          b.y += ny * push;
        }
      }
    }
    for (const p of arr) this.collide(p);

    // 5. gem spawning
    this.gemTimer -= dt;
    if (this.gemTimer <= 0) {
      this.gemTimer = GEM_SPAWN_EVERY;
      let normal = 0;
      for (const g of this.gems) if (!g.gold) normal++;
      if (normal < MAX_GEMS) this.spawnGem(false);
    }
    this.goldTimer -= dt;
    if (this.goldTimer <= 0) {
      this.goldTimer = GOLD_EVERY;
      let hasGold = false;
      for (const g of this.gems) if (g.gold) { hasGold = true; break; }
      if (!hasGold) {
        const before = this.nextGemId;
        this.spawnGem(true);
        if (this.nextGemId !== before) {
          const g = this.gems[this.gems.length - 1];
          this.event('gold', { x: Math.round(g.x), y: Math.round(g.y) });
        }
      }
    }

    // 6. gems: expiry and pickup
    const pickupR2 = PICKUP_R * PICKUP_R;
    for (let i = this.gems.length - 1; i >= 0; i--) {
      const g = this.gems[i];
      if (g.gold) {
        g.ttl -= dt;
        if (g.ttl <= 0) {
          this.gems.splice(i, 1);
          this.event('gemgone', { x: Math.round(g.x), y: Math.round(g.y), gold: true });
          continue;
        }
      }
      for (const p of arr) {
        if (p.stun > 0) continue;
        const dx = p.x - g.x;
        const dy = p.y - g.y;
        if (dx * dx + dy * dy < pickupR2) {
          p.score += g.value;
          this.gems.splice(i, 1);
          this.event('pickup', { id: p.id, x: Math.round(g.x), y: Math.round(g.y), v: g.value, gold: g.gold });
          break;
        }
      }
    }

    if (this.time <= 0) {
      this.time = 0;
      this.phase = 'ended';
      this.event('end', {});
    }
    void map;
  }

  snapshot() {
    const players = [];
    for (const p of this.players.values()) {
      let f = 0;
      if (p.dashing) f |= 1;
      if (p.stun > 0) f |= 2;
      if (p.connected) f |= 4;
      if (p.dashCd <= 0) f |= 8;
      players.push([
        p.id,
        Math.round(p.x * 10) / 10,
        Math.round(p.y * 10) / 10,
        f,
        p.score,
        Math.round((p.dashCd / DASH_CD) * 100) / 100,
        Math.round(p.stun * 100) / 100,
      ]);
    }
    const gems = this.gems.map((g) => [
      g.id,
      Math.round(g.x),
      Math.round(g.y),
      g.value,
      g.gold ? Math.round((g.ttl / g.maxTtl) * 100) / 100 : 1,
    ]);
    const events = this.events;
    this.events = [];
    return {
      type: 'state',
      tick: this.tickCount,
      phase: this.phase,
      cd: this.phase === 'countdown' ? Math.ceil(this.countdown) : 0,
      time: Math.max(0, Math.round(this.time * 10) / 10),
      p: players,
      g: gems,
      e: events,
    };
  }

  results() {
    const list = [];
    for (const p of this.players.values()) {
      list.push({ id: p.id, name: p.name, color: p.color, score: p.score });
    }
    list.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    let rank = 0;
    let prev = null;
    list.forEach((r, i) => {
      if (prev === null || r.score !== prev) { rank = i + 1; prev = r.score; }
      r.rank = rank;
    });
    return list;
  }
}

module.exports = { Game, DURATIONS, R, DASH_CD, SPEED };
