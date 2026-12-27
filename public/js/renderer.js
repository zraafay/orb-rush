// Canvas 2D renderer for Orb Rush.
// Snapshots arrive about 30 times per second. The renderer draws them a
// little in the past and blends between two snapshots for smooth motion.

import { sfx } from './audio.js';

const TAU = Math.PI * 2;
const PLAYER_R = 24;

function rgba(hex, a) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
}

function mix(hex, target, t) {
  const h = hex.replace('#', '');
  const n = parseInt(h, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const tr = parseInt(target.slice(1, 3), 16);
  const tg = parseInt(target.slice(3, 5), 16);
  const tb = parseInt(target.slice(5, 7), 16);
  return 'rgb(' + Math.round(r + (tr - r) * t) + ',' + Math.round(g + (tg - g) * t) + ',' + Math.round(b + (tb - b) * t) + ')';
}

function rr(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

export class Renderer {
  constructor(canvas, input) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.input = input;
    this.map = null;
    this.snaps = [];
    this.players = new Map(); // id -> { name, color }
    this.look = new Map();    // id -> { x, y } last movement direction for the eyes
    this.localId = null;
    this.delay = 70;
    this.parts = [];
    this.popups = [];
    this.rings = [];
    this.shake = 0;
    this.banner = null;
    this.cdSoundAt = 0;
    this.lastCd = 0;
    this.combo = 0;
    this.comboAt = 0;
    this.leaderId = null;
    this.dpr = 1;
    this.w = 0;
    this.h = 0;
    this.scale = 1;
    this.ox = 0;
    this.oy = 0;
    this.running = false;
    this.raf = 0;
    this.last = 0;
    this._loop = this._loop.bind(this);
    this.resize();
  }

  resize() {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.max(1, Math.round(this.w * this.dpr));
    this.canvas.height = Math.max(1, Math.round(this.h * this.dpr));
    this._layout();
  }

  _layout() {
    const map = this.map;
    if (!map) return;
    const padX = 10;
    const padT = 62;
    const padB = 14;
    const availW = Math.max(60, this.w - padX * 2);
    const availH = Math.max(60, this.h - padT - padB);
    this.scale = Math.min(availW / map.w, availH / map.h);
    this.ox = padX + (availW - map.w * this.scale) / 2;
    this.oy = padT + (availH - map.h * this.scale) / 2;
  }

  toWorld(clientX, clientY) {
    return { x: (clientX - this.ox) / this.scale, y: (clientY - this.oy) / this.scale };
  }

  setMatch(map, players, localId) {
    this.map = map;
    this.players = new Map(players.map((p) => [p.id, { name: p.name, color: p.color }]));
    this.localId = localId;
    this.snaps = [];
    this.parts = [];
    this.popups = [];
    this.rings = [];
    this.look = new Map();
    this.shake = 0;
    this.banner = null;
    this.combo = 0;
    this.lastCd = 0;
    this.leaderId = null;
    this._layout();
  }

  ingest(state) {
    const now = performance.now();
    const p = new Map();
    for (const row of state.p) {
      p.set(row[0], { x: row[1], y: row[2], flags: row[3], score: row[4], cd: row[5], stun: row[6] });
    }
    const g = state.g.map((row) => ({ id: row[0], x: row[1], y: row[2], v: row[3], ttl: row[4] }));
    this.snaps.push({ at: now, tick: state.tick, p, g, time: state.time, phase: state.phase, cd: state.cd });
    if (this.snaps.length > 10) this.snaps.shift();
    // HUD data for the touch dash button
    this.cd = state.cd;
    this.phase = state.phase;
    if (state.cd > 0 && state.cd !== this.lastCd) {
      this.lastCd = state.cd;
      sfx.count(state.cd);
    }
    if (state.phase === 'playing') this.lastCd = 0;
    // leader (only when someone scored)
    let top = null;
    for (const row of state.p) {
      if (row[4] > 0 && (!top || row[4] > top.score)) top = { id: row[0], score: row[4] };
    }
    this.leaderId = top ? top.id : null;
  }

  handleEvents(events) {
    const now = performance.now();
    for (const e of events) {
      if (e.t === 'pickup') {
        const info = this.players.get(e.id);
        const col = e.gold ? '#ffd23f' : (info ? info.color : '#57d8ff');
        this._burst(e.x, e.y, e.gold ? '#ffd23f' : '#57d8ff', e.gold ? 18 : 8, e.gold ? 220 : 150);
        this._popup(e.x, e.y - 16, '+' + e.v, e.gold ? '#ffe066' : '#ffffff', e.gold ? 30 : 20);
        if (e.id === this.localId) {
          if (now - this.comboAt > 1400) this.combo = 0; else this.combo = Math.min(this.combo + 1, 12);
          this.comboAt = now;
          sfx.pickup(this.combo, e.gold);
        }
        void col;
      } else if (e.t === 'hit') {
        this._burst(e.x, e.y, '#ffffff', 16, 260);
        this.rings.push({ x: e.x, y: e.y, r: 12, max: 96, life: 0.32, maxLife: 0.32, color: '#ffffff' });
        if (e.drop > 0) this._popup(e.x, e.y - 26, '-' + e.drop, '#ff6b81', 24);
        this.shake = Math.max(this.shake, e.b === this.localId ? 14 : 7);
        if (e.b === this.localId) sfx.steal();
        else if (e.a === this.localId) sfx.hit();
        else sfx.hitSoft();
      } else if (e.t === 'dash') {
        const info = this.players.get(e.id);
        this._burst(e.x, e.y, info ? info.color : '#ffffff', 5, 90);
        if (e.id === this.localId) sfx.dash();
      } else if (e.t === 'gold') {
        this.rings.push({ x: e.x, y: e.y, r: 8, max: 120, life: 0.7, maxLife: 0.7, color: '#ffd23f' });
        this._popup(e.x, e.y - 22, 'GOLDEN GEM!', '#ffd23f', 22);
        sfx.goldSpawn();
      } else if (e.t === 'gemgone') {
        this._burst(e.x, e.y, '#ffd23f', 8, 110);
      } else if (e.t === 'go') {
        this.banner = { text: 'GO!', at: now, color: '#72f05a' };
        sfx.go();
      }
    }
  }

  _burst(x, y, color, count, speed) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * TAU;
      const sp = speed * (0.35 + Math.random() * 0.65);
      this.parts.push({
        x, y,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        life: 0.35 + Math.random() * 0.3, maxLife: 0.6,
        size: 2.5 + Math.random() * 3.5, color,
      });
    }
    if (this.parts.length > 320) this.parts.splice(0, this.parts.length - 320);
  }

  _popup(x, y, text, color, size) {
    this.popups.push({ x, y, text, color, size: size || 20, life: 0.9, maxLife: 0.9 });
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this._loop);
  }

  stop() {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  _loop(now) {
    if (!this.running) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - this.last) / 1000));
    this.last = now;
    this._update(dt);
    this._draw(now, dt);
    this.raf = requestAnimationFrame(this._loop);
  }

  _update(dt) {
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i];
      p.life -= dt;
      if (p.life <= 0) { this.parts.splice(i, 1); continue; }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= Math.exp(-4 * dt);
      p.vy *= Math.exp(-4 * dt);
    }
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.life -= dt;
      p.y -= 42 * dt;
      if (p.life <= 0) this.popups.splice(i, 1);
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life -= dt;
      if (r.life <= 0) this.rings.splice(i, 1);
    }
    this.shake = Math.max(0, this.shake - dt * 30);
  }

  // Blend between the two snapshots around (now - delay).
  _view(now) {
    const snaps = this.snaps;
    if (!snaps.length) return { players: [], gems: [] };
    const t = now - this.delay;
    let a = snaps[0];
    let b = snaps[0];
    let alpha = 0;
    const last = snaps[snaps.length - 1];
    if (t >= last.at) {
      a = last;
      b = last;
    } else if (t > snaps[0].at) {
      for (let i = 0; i < snaps.length - 1; i++) {
        if (t >= snaps[i].at && t <= snaps[i + 1].at) {
          a = snaps[i];
          b = snaps[i + 1];
          alpha = (t - a.at) / Math.max(1, b.at - a.at);
          break;
        }
      }
    }
    const players = [];
    for (const [id, cur] of b.p) {
      const prev = a.p.get(id);
      const x = prev ? prev.x + (cur.x - prev.x) * alpha : cur.x;
      const y = prev ? prev.y + (cur.y - prev.y) * alpha : cur.y;
      let dx = 0;
      let dy = 0;
      if (prev) { dx = (cur.x - prev.x) / Math.max(0.001, b.at - a.at); dy = (cur.y - prev.y) / Math.max(0.001, b.at - a.at); }
      players.push({ id, x, y, flags: cur.flags, score: cur.score, cd: cur.cd, stun: cur.stun, vx: dx * 1000, vy: dy * 1000 });
    }
    const gems = [];
    for (const cur of b.g) {
      const prev = a.g.find((g) => g.id === cur.id);
      const x = prev ? prev.x + (cur.x - prev.x) * alpha : cur.x;
      const y = prev ? prev.y + (cur.y - prev.y) * alpha : cur.y;
      gems.push({ id: cur.id, x, y, v: cur.v, ttl: cur.ttl });
    }
    return { players, gems, time: b.time, phase: b.phase, cd: b.cd };
  }

  _draw(now) {
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#070b18');
    bg.addColorStop(1, '#0c1330');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    if (!this.map) return;
    const view = this._view(now);
    const s = this.scale;
    const ox = this.ox;
    const oy = this.oy;
    const shx = this.shake > 0.2 ? (Math.random() - 0.5) * this.shake : 0;
    const shy = this.shake > 0.2 ? (Math.random() - 0.5) * this.shake : 0;

    ctx.save();
    ctx.translate(ox + shx, oy + shy);
    ctx.scale(s, s);

    this._arena(ctx);
    this._obstacles(ctx);
    this._gems(ctx, view.gems, now);
    this._players(ctx, view.players, now);
    this._effects(ctx);

    ctx.restore();

    this._overlay(ctx, view, now, w, h);
  }

  _arena(ctx) {
    const map = this.map;
    // outer glow frame
    ctx.save();
    rr(ctx, -6, -6, map.w + 12, map.h + 12, 26);
    ctx.fillStyle = '#101a3c';
    ctx.fill();
    rr(ctx, 0, 0, map.w, map.h, 22);
    const g = ctx.createLinearGradient(0, 0, map.w, map.h);
    g.addColorStop(0, '#121c3d');
    g.addColorStop(1, '#0b122c');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.clip();

    // floor grid
    ctx.strokeStyle = 'rgba(120,150,255,0.07)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let x = 50; x < map.w; x += 50) { ctx.moveTo(x, 0); ctx.lineTo(x, map.h); }
    for (let y = 50; y < map.h; y += 50) { ctx.moveTo(0, y); ctx.lineTo(map.w, y); }
    ctx.stroke();

    // center glow
    const rg = ctx.createRadialGradient(map.w / 2, map.h / 2, 40, map.w / 2, map.h / 2, map.w * 0.62);
    rg.addColorStop(0, 'rgba(80,110,255,0.13)');
    rg.addColorStop(1, 'rgba(80,110,255,0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, map.w, map.h);
    ctx.restore();

    // neon border
    ctx.save();
    ctx.shadowColor = '#4d6dff';
    ctx.shadowBlur = 22;
    rr(ctx, 0, 0, map.w, map.h, 22);
    ctx.strokeStyle = '#5b7cff';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();
  }

  _obstacles(ctx) {
    const map = this.map;
    ctx.save();
    for (const o of map.obstacles) {
      ctx.shadowColor = 'rgba(70,100,255,0.75)';
      ctx.shadowBlur = 16;
      rr(ctx, o.x, o.y, o.w, o.h, 12);
      const g = ctx.createLinearGradient(o.x, o.y, o.x, o.y + o.h);
      g.addColorStop(0, '#22336e');
      g.addColorStop(1, '#162250');
      ctx.fillStyle = g;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(130,160,255,0.85)';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      // inner highlight
      rr(ctx, o.x + 5, o.y + 5, o.w - 10, Math.min(10, o.h - 10), 5);
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.fill();
    }
    ctx.restore();
  }

  _gems(ctx, gems, now) {
    ctx.save();
    for (const g of gems) {
      const gold = g.v >= 5;
      const pulse = 1 + 0.12 * Math.sin(now / 200 + g.id * 1.7);
      const r = (gold ? 17 : 11) * pulse;
      let alpha = 1;
      if (gold && g.ttl < 0.3) alpha = 0.35 + 0.65 * Math.abs(Math.sin(now / 90));
      ctx.globalAlpha = alpha;
      ctx.shadowColor = gold ? '#ffd23f' : '#4dd4ff';
      ctx.shadowBlur = gold ? 26 : 16;
      ctx.fillStyle = gold ? '#ffd23f' : '#4dd4ff';
      ctx.beginPath();
      if (gold) {
        const rot = now / 700;
        for (let i = 0; i < 8; i++) {
          const a = rot + (i * Math.PI) / 4;
          const rad = i % 2 === 0 ? r * 1.25 : r * 0.62;
          const x = g.x + Math.cos(a) * rad;
          const y = g.y + Math.sin(a) * rad;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
      } else {
        ctx.moveTo(g.x, g.y - r);
        ctx.lineTo(g.x + r * 0.8, g.y);
        ctx.lineTo(g.x, g.y + r);
        ctx.lineTo(g.x - r * 0.8, g.y);
      }
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.beginPath();
      ctx.arc(g.x - r * 0.22, g.y - r * 0.25, Math.max(1.4, r * 0.2), 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  _players(ctx, players, now) {
    const s = this.scale;
    for (const pl of players) {
      const info = this.players.get(pl.id) || { name: '?', color: '#ffffff' };
      const color = info.color;
      const offline = (pl.flags & 4) === 0;
      const dashing = (pl.flags & 1) !== 0;
      const stunned = (pl.flags & 2) !== 0 || pl.stun > 0;
      const dashReady = (pl.flags & 8) !== 0;
      const isLocal = pl.id === this.localId;

      // remember look direction for the eyes
      let look = this.look.get(pl.id) || { x: 0, y: 1 };
      if (Math.hypot(pl.vx, pl.vy) > 40) {
        look = { x: pl.vx / Math.hypot(pl.vx, pl.vy), y: pl.vy / Math.hypot(pl.vx, pl.vy) };
        this.look.set(pl.id, look);
      }

      ctx.save();
      ctx.globalAlpha = offline ? 0.4 : 1;

      // shadow
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      ctx.ellipse(pl.x, pl.y + PLAYER_R * 0.82, PLAYER_R * 0.95, PLAYER_R * 0.4, 0, 0, TAU);
      ctx.fill();

      // dash trail / glow
      if (dashing) {
        ctx.save();
        ctx.globalAlpha = 0.35;
        ctx.fillStyle = color;
        for (let i = 1; i <= 3; i++) {
          ctx.beginPath();
          ctx.arc(pl.x - look.x * i * 15, pl.y - look.y * i * 15, PLAYER_R * (1 - i * 0.18), 0, TAU);
          ctx.fill();
        }
        ctx.restore();
      }

      ctx.shadowColor = color;
      ctx.shadowBlur = dashing ? 34 : 18;

      // body
      const wob = stunned ? Math.sin(now / 40) * 2 : 0;
      ctx.beginPath();
      ctx.arc(pl.x + wob, pl.y, PLAYER_R, 0, TAU);
      const bg = ctx.createRadialGradient(pl.x - 8, pl.y - 10, 3, pl.x, pl.y, PLAYER_R);
      bg.addColorStop(0, mix(color, '#ffffff', 0.55));
      bg.addColorStop(0.55, color);
      bg.addColorStop(1, mix(color, '#000000', 0.28));
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.shadowBlur = 0;

      // outline
      ctx.lineWidth = isLocal ? 3.2 : 2.4;
      ctx.strokeStyle = isLocal ? '#ffffff' : 'rgba(6,10,25,0.6)';
      ctx.stroke();

      // eyes
      const ex = look.x * 4.5;
      const ey = look.y * 4.5;
      const px = -look.y * 7.5;
      const py = look.x * 7.5;
      for (const side of [-1, 1]) {
        const cx = pl.x + ex + px * side;
        const cy = pl.y + ey + py * side - 2;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(cx, cy, 6, 0, TAU);
        ctx.fill();
        ctx.fillStyle = '#101426';
        ctx.beginPath();
        ctx.arc(cx + look.x * 2.2, cy + look.y * 2.2, 2.9, 0, TAU);
        ctx.fill();
        if (stunned) {
          // X eyes when stunned
          ctx.strokeStyle = '#101426';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(cx - 3.5, cy - 3.5); ctx.lineTo(cx + 3.5, cy + 3.5);
          ctx.moveTo(cx + 3.5, cy - 3.5); ctx.lineTo(cx - 3.5, cy + 3.5);
          ctx.stroke();
        }
      }

      // dash cooldown ring for the local player
      if (isLocal && !dashReady && pl.cd > 0) {
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(pl.x, pl.y, PLAYER_R + 8, 0, TAU);
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(pl.x, pl.y, PLAYER_R + 8, -Math.PI / 2, -Math.PI / 2 + TAU * (1 - pl.cd));
        ctx.stroke();
      }

      // stun stars
      if (stunned) {
        ctx.fillStyle = '#ffe066';
        for (let i = 0; i < 3; i++) {
          const a = now / 160 + (i * TAU) / 3;
          ctx.beginPath();
          ctx.arc(pl.x + Math.cos(a) * 20, pl.y - PLAYER_R - 12 + Math.sin(a) * 6, 3.4, 0, TAU);
          ctx.fill();
        }
      }

      // name label (kept at a constant screen size and inside the arena)
      const fs = 13 / s;
      ctx.font = '700 ' + fs + 'px "Segoe UI", system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      const labelHalf = 8 / s;
      const halfText = Math.max(labelHalf, (ctx.measureText(info.name).width || 0) / 2 + 4 / s);
      const map = this.map;
      const lx = map ? Math.max(halfText + 4, Math.min(map.w - halfText - 4, pl.x)) : pl.x;
      const ly = Math.max(fs * 1.4, pl.y - PLAYER_R - 12 / s);
      ctx.lineWidth = 4 / s;
      ctx.strokeStyle = 'rgba(5,8,20,0.9)';
      ctx.strokeText(info.name, lx, ly);
      ctx.fillStyle = isLocal ? '#ffffff' : rgba(color, 0.95);
      ctx.fillText(info.name, lx, ly);

      // crown for the current leader
      if (this.leaderId === pl.id) {
        const cy = ly - fs * 1.25;
        const cw = 15 / s;
        ctx.fillStyle = '#ffd23f';
        ctx.beginPath();
        ctx.moveTo(lx - cw, cy + cw * 0.7);
        ctx.lineTo(lx - cw, cy - cw * 0.25);
        ctx.lineTo(lx - cw * 0.45, cy + cw * 0.25);
        ctx.lineTo(lx, cy - cw * 0.5);
        ctx.lineTo(lx + cw * 0.45, cy + cw * 0.25);
        ctx.lineTo(lx + cw, cy - cw * 0.25);
        ctx.lineTo(lx + cw, cy + cw * 0.7);
        ctx.closePath();
        ctx.fill();
      }

      ctx.restore();
    }
  }

  _effects(ctx) {
    ctx.save();
    for (const p of this.parts) {
      const a = Math.max(0, p.life / p.maxLife);
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (0.4 + 0.6 * a), 0, TAU);
      ctx.fill();
    }
    for (const r of this.rings) {
      const k = 1 - r.life / r.maxLife;
      ctx.globalAlpha = Math.max(0, 1 - k);
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 5 * (1 - k) + 1;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.r + (r.max - r.r) * k, 0, TAU);
      ctx.stroke();
    }
    const s = this.scale;
    for (const p of this.popups) {
      const a = Math.max(0, Math.min(1, p.life / p.maxLife + 0.15));
      ctx.globalAlpha = a;
      const fs = p.size / s;
      ctx.font = '800 ' + fs + 'px "Segoe UI", system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 5 / s;
      ctx.strokeStyle = 'rgba(5,8,20,0.9)';
      ctx.strokeText(p.text, p.x, p.y);
      ctx.fillStyle = p.color;
      ctx.fillText(p.text, p.x, p.y);
    }
    ctx.restore();
  }

  _overlay(ctx, view, now, w, h) {
    // Big countdown number in the middle of the arena.
    if (this.phase === 'countdown' || view.phase === 'countdown') {
      const cd = view.cd || this.cd || 0;
      if (cd > 0) {
        const t = (Math.ceil(now / 250) * 250 - now) / 250; // 0..1 within each quarter second
        const pop = 1 + (1 - t) * 0.35;
        const size = Math.min(w, h) * 0.3;
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '900 ' + Math.round(size * pop) + 'px "Segoe UI", system-ui, -apple-system, sans-serif';
        ctx.shadowColor = '#4dd4ff';
        ctx.shadowBlur = 40;
        ctx.fillStyle = '#ffffff';
        ctx.fillText(String(cd), w / 2, h / 2);
        ctx.restore();
      }
    }
    if (this.banner) {
      const age = now - this.banner.at;
      if (age > 900) {
        this.banner = null;
      } else {
        const k = age / 900;
        ctx.save();
        ctx.globalAlpha = k < 0.6 ? 1 : 1 - (k - 0.6) / 0.4;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const size = Math.min(w, h) * (0.2 + k * 0.08);
        ctx.font = '900 ' + Math.round(size) + 'px "Segoe UI", system-ui, -apple-system, sans-serif';
        ctx.shadowColor = this.banner.color;
        ctx.shadowBlur = 36;
        ctx.fillStyle = this.banner.color;
        ctx.fillText(this.banner.text, w / 2, h / 2 - 10);
        ctx.restore();
      }
    }

    const input = this.input;
    if (!input) return;
    const playing = view.phase === 'playing' || this.phase === 'playing';

    // Touch controls
    if (input.touchMode) {
      const baseR = input.joyRadius;
      const defX = 98;
      const defY = h - 118;
      const j = input.joy;
      const bx = j.active ? j.baseX : defX;
      const by = j.active ? j.baseY : defY;
      ctx.save();
      ctx.globalAlpha = j.active ? 0.75 : 0.32;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(bx, by, baseR, 0, TAU);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fill();
      let kx = bx;
      let ky = by;
      if (j.active) {
        const dx = j.x - bx;
        const dy = j.y - by;
        const d = Math.hypot(dx, dy);
        const lim = Math.min(d, baseR * 0.75);
        if (d > 0.001) { kx = bx + (dx / d) * lim; ky = by + (dy / d) * lim; }
      }
      ctx.globalAlpha = j.active ? 0.95 : 0.5;
      ctx.beginPath();
      ctx.arc(kx, ky, baseR * 0.42, 0, TAU);
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.fill();
      ctx.restore();

      // Dash button
      const local = view.players.find((p) => p.id === this.localId);
      const ready = local ? ((local.flags & 8) !== 0) : true;
      const cd = local ? local.cd : 0;
      const dx2 = w - 88;
      const dy2 = h - 102;
      const r2 = 46;
      ctx.save();
      const col = (this.players.get(this.localId) || { color: '#4dc9ff' }).color;
      ctx.beginPath();
      ctx.arc(dx2, dy2, r2, 0, TAU);
      ctx.fillStyle = ready && playing ? rgba(col, 0.3) : 'rgba(255,255,255,0.08)';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = ready && playing ? rgba(col, 0.95) : 'rgba(255,255,255,0.35)';
      ctx.stroke();
      if (!ready && cd > 0) {
        ctx.strokeStyle = 'rgba(255,255,255,0.8)';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(dx2, dy2, r2 + 6, -Math.PI / 2, -Math.PI / 2 + TAU * (1 - cd));
        ctx.stroke();
      }
      // press pulse
      const age = now - input.dashPulseAt;
      if (age >= 0 && age < 220) {
        ctx.globalAlpha = 1 - age / 220;
        ctx.beginPath();
        ctx.arc(dx2, dy2, r2 + (age / 220) * 16, 0, TAU);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = ready && playing ? '#ffffff' : 'rgba(255,255,255,0.55)';
      ctx.font = '800 15px "Segoe UI", system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('DASH', dx2, dy2);
      ctx.restore();
    } else if (playing) {
      // Small desktop hint at the bottom of the screen.
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = '#cfd8ff';
      ctx.font = '600 12px "Segoe UI", system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText('WASD / Arrows to move  ·  Space / Click to dash  ·  P to pause', w / 2, h - 10);
      ctx.restore();
    }
  }
}
