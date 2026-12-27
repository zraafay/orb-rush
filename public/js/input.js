// Keyboard, mouse and touch input.
// Desktop: WASD / arrow keys to move, Space / Shift / E / left click to dash.
// Touch: left half of the screen is a floating joystick, right half is the dash button.

export class Input {
  constructor(el) {
    this.el = el;
    this.keys = new Set();
    this.joy = { active: false, id: -1, baseX: 0, baseY: 0, x: 0, y: 0, dx: 0, dy: 0 };
    this.joyRadius = 58;
    this.dashQueued = false;
    this.dashPulseAt = 0;
    this.dashPulseX = 0;
    this.dashPulseY = 0;
    this.enabled = false;
    this.allowPause = false;
    this.onPause = null;
    this.touchMode = (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || ('ontouchstart' in window);
    this._bind();
  }

  _bind() {
    window.addEventListener('keydown', (e) => {
      if (this._typing(e)) return;
      const isPause = e.code === 'KeyP' || e.code === 'Escape';
      if (isPause) {
        if (this.onPause && (this.enabled || this.allowPause)) { e.preventDefault(); this.onPause(); }
        return;
      }
      if (!this.enabled) return;
      if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'KeyE' || e.code === 'KeyK') {
        this.triggerDash();
      }
    });
    window.addEventListener('keyup', (e) => { this.keys.delete(e.code); });
    window.addEventListener('blur', () => { this.keys.clear(); this._endJoy(); });

    const el = this.el;
    el.addEventListener('pointerdown', (e) => this._down(e));
    el.addEventListener('pointermove', (e) => this._move(e));
    el.addEventListener('pointerup', (e) => this._up(e));
    el.addEventListener('pointercancel', (e) => this._up(e));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _typing(e) {
    const t = e.target;
    return !!(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT'));
  }

  _down(e) {
    if (!this.enabled) return;
    e.preventDefault();
    try { this.el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    if (e.pointerType === 'mouse') {
      if (e.button === 0) this.triggerDash(e.clientX, e.clientY);
      return;
    }
    this.touchMode = true;
    if (e.clientX < window.innerWidth * 0.5) {
      if (!this.joy.active) {
        this.joy.active = true;
        this.joy.id = e.pointerId;
        this.joy.baseX = e.clientX;
        this.joy.baseY = e.clientY;
        this.joy.x = e.clientX;
        this.joy.y = e.clientY;
        this.joy.dx = 0;
        this.joy.dy = 0;
      }
    } else {
      this.triggerDash(e.clientX, e.clientY);
    }
  }

  _move(e) {
    if (!this.joy.active || e.pointerId !== this.joy.id) return;
    const R = this.joyRadius;
    let dx = e.clientX - this.joy.baseX;
    let dy = e.clientY - this.joy.baseY;
    let d = Math.hypot(dx, dy);
    if (d > R) {
      // drag the base along so the stick never gets stuck at its limit
      this.joy.baseX += (dx / d) * (d - R);
      this.joy.baseY += (dy / d) * (d - R);
      dx = e.clientX - this.joy.baseX;
      dy = e.clientY - this.joy.baseY;
      d = Math.hypot(dx, dy);
    }
    this.joy.x = e.clientX;
    this.joy.y = e.clientY;
    if (d < 7) { this.joy.dx = 0; this.joy.dy = 0; return; }
    const mag = Math.min(1, d / R);
    this.joy.dx = (dx / d) * mag;
    this.joy.dy = (dy / d) * mag;
  }

  _up(e) {
    if (this.joy.active && e.pointerId === this.joy.id) this._endJoy();
  }

  _endJoy() {
    this.joy.active = false;
    this.joy.id = -1;
    this.joy.dx = 0;
    this.joy.dy = 0;
  }

  triggerDash(x, y) {
    if (!this.enabled) return;
    this.dashQueued = true;
    this.dashPulseAt = performance.now();
    if (typeof x === 'number') { this.dashPulseX = x; this.dashPulseY = y; }
  }

  consumeDash() {
    if (!this.dashQueued) return false;
    this.dashQueued = false;
    return true;
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (!on) this.reset();
  }

  reset() {
    this.keys.clear();
    this._endJoy();
    this.dashQueued = false;
  }

  getMove() {
    if (this.joy.active) return { x: this.joy.dx, y: this.joy.dy };
    let x = 0;
    let y = 0;
    const k = this.keys;
    if (k.has('KeyA') || k.has('ArrowLeft')) x -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) x += 1;
    if (k.has('KeyW') || k.has('ArrowUp')) y -= 1;
    if (k.has('KeyS') || k.has('ArrowDown')) y += 1;
    const len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; }
    return { x, y };
  }
}
