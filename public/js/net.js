// WebSocket connection helper with readable LAN connection errors.

export class Net {
  constructor() {
    this.ws = null;
    this.handlers = new Map();
    this.connected = false;
    this.manualClose = false;
  }

  on(type, fn) {
    let arr = this.handlers.get(type);
    if (!arr) { arr = []; this.handlers.set(type, arr); }
    arr.push(fn);
    return this;
  }

  _emit(type, data) {
    const arr = this.handlers.get(type);
    if (!arr) return;
    for (const fn of arr) {
      try { fn(data); } catch (err) { console.error(err); }
    }
  }

  connect(host, port, timeoutMs = 6000) {
    this.disconnect();
    this.manualClose = false;
    return new Promise((resolve, reject) => {
      let ws;
      const url = 'ws://' + host + ':' + port + '/ws';
      try {
        ws = new WebSocket(url);
      } catch (err) {
        reject(new Error('That address is not valid. Check the host IP and the port.'));
        return;
      }
      this.ws = ws;
      let settled = false;
      let opened = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch (e) { /* ignore */ }
        reject(new Error('The host did not answer. Check the address, that both devices are on the same Wi-Fi, and that the host game is running.'));
      }, timeoutMs);

      ws.onopen = () => {
        opened = true;
        this.connected = true;
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch (e) { return; }
        if (msg && typeof msg.type === 'string') this._emit(msg.type, msg);
      };
      ws.onerror = () => { /* onclose follows */ };
      ws.onclose = (ev) => {
        clearTimeout(timer);
        // Ignore sockets that were already replaced or closed on purpose.
        if (this.ws !== ws) {
          if (!settled) {
            settled = true;
            reject(new Error('Cannot reach the host. Check the IP address and port, the Wi-Fi network, and the firewall on the host PC.'));
          }
          return;
        }
        this.ws = null;
        this.connected = false;
        if (!settled) {
          settled = true;
          reject(new Error('Cannot reach the host. Check the IP address and port, the Wi-Fi network, and the firewall on the host PC.'));
          return;
        }
        if (opened) {
          this._emit('_disconnected', { code: ev.code, reason: ev.reason, manual: this.manualClose, replaced: ev.code === 4001 });
        }
      };
    });
  }

  send(obj) {
    if (this.ws && this.ws.readyState === 1) {
      try { this.ws.send(JSON.stringify(obj)); return true; } catch (e) { /* ignore */ }
    }
    return false;
  }

  disconnect() {
    this.manualClose = true;
    const ws = this.ws;
    this.ws = null;
    this.connected = false;
    if (ws) {
      try { ws.close(); } catch (e) { /* ignore */ }
    }
  }
}
