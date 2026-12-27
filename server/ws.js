'use strict';
// Minimal RFC 6455 WebSocket server built on Node's http module.
// No external dependencies, so the game runs fully offline.

const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'; // RFC 6455 magic string
const MAX_MESSAGE = 8 * 1024; // bytes; game messages are tiny

function encodeFrame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) {
    head = Buffer.allocUnsafe(2);
    head[1] = len;
  } else if (len < 65536) {
    head = Buffer.allocUnsafe(4);
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.allocUnsafe(10);
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  head[0] = 0x80 | opcode; // FIN + opcode (server frames are never masked)
  return Buffer.concat([head, payload]);
}

class WSConnection extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this._buf = Buffer.alloc(0);
    this._frag = null;
    this._closed = false;
    this.isAlive = true;
    try { socket.setNoDelay(true); } catch (e) { /* ignore */ }
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._finish());
    socket.on('error', () => this._finish());
    socket.on('end', () => this._finish());
  }

  get open() { return !this._closed && !this.socket.destroyed; }

  send(text) {
    if (!this.open) return;
    try { this.socket.write(encodeFrame(0x1, Buffer.from(text, 'utf8'))); } catch (e) { this.destroy(); }
  }

  ping() {
    if (!this.open) return;
    try { this.socket.write(encodeFrame(0x9, Buffer.alloc(0))); } catch (e) { /* ignore */ }
  }

  close(code = 1000, reason = '') {
    if (this._closed) return;
    const rb = Buffer.from(String(reason), 'utf8').subarray(0, 100);
    const payload = Buffer.allocUnsafe(2 + rb.length);
    payload.writeUInt16BE(code & 0xffff, 0);
    rb.copy(payload, 2);
    try { this.socket.write(encodeFrame(0x8, payload)); } catch (e) { /* ignore */ }
    try { this.socket.end(); } catch (e) { /* ignore */ }
    this._finish();
    const t = setTimeout(() => { try { this.socket.destroy(); } catch (e) { /* ignore */ } }, 1000);
    if (t.unref) t.unref();
  }

  destroy() {
    try { this.socket.destroy(); } catch (e) { /* ignore */ }
    this._finish();
  }

  _finish() {
    if (this._closed) return;
    this._closed = true;
    this.emit('close');
  }

  _onData(chunk) {
    if (this._closed) return;
    this._buf = this._buf.length ? Buffer.concat([this._buf, chunk]) : chunk;
    while (!this._closed) {
      const buf = this._buf;
      if (buf.length < 2) return;
      const b0 = buf[0];
      const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_MESSAGE)) { this.close(1009, 'Message too large'); return; }
        len = Number(big);
        off = 10;
      }
      if (!masked) { this.close(1002, 'Client frames must be masked'); return; }
      if (len > MAX_MESSAGE) { this.close(1009, 'Message too large'); return; }
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4);
      off += 4;
      const payload = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) payload[i] = buf[off + i] ^ mask[i & 3];
      this._buf = buf.subarray(off + len);

      if (opcode === 0x8) { this.close(1000); return; }
      if (opcode === 0x9) {
        try { this.socket.write(encodeFrame(0xA, payload)); } catch (e) { /* ignore */ }
        continue;
      }
      if (opcode === 0xA) { this.isAlive = true; continue; }
      if (opcode === 0x1 || opcode === 0x0) {
        this._frag = this._frag ? Buffer.concat([this._frag, payload]) : payload;
        if (this._frag.length > MAX_MESSAGE) { this.close(1009, 'Message too large'); return; }
        if (fin) {
          const text = this._frag.toString('utf8');
          this._frag = null;
          this.emit('message', text);
        }
        continue;
      }
      if (opcode !== 0x2) { this.close(1002, 'Unsupported frame'); return; }
      // binary frames are ignored
    }
  }
}

function attachWebSocket(httpServer, wsPath, onConnection) {
  httpServer.on('upgrade', (req, socket, head) => {
    socket.on('error', () => { /* ignore */ });
    let pathname = '';
    try { pathname = new URL(req.url, 'http://localhost').pathname; } catch (e) { /* ignore */ }
    const key = req.headers['sec-websocket-key'];
    const upgrade = String(req.headers.upgrade || '').toLowerCase();
    const okKey = typeof key === 'string' && /^[A-Za-z0-9+/=]{16,64}$/.test(key);
    if (pathname !== wsPath || upgrade !== 'websocket' || !okKey) {
      try {
        socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      } catch (e) { /* ignore */ }
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    try {
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
      );
    } catch (e) {
      socket.destroy();
      return;
    }
    const conn = new WSConnection(socket);
    onConnection(conn, req);
    if (head && head.length) conn._onData(head);
  });
}

module.exports = { attachWebSocket, WSConnection };
