'use strict';
// Tiny RFC 6455 WebSocket client for the automated tests.
// Uses only net + crypto, so tests do not depend on the built-in WebSocket.

const net = require('net');
const crypto = require('crypto');
const { EventEmitter } = require('events');

function encodeMasked(opcode, payload) {
  const len = payload.length;
  let hdr;
  if (len < 126) {
    hdr = Buffer.alloc(2);
    hdr[1] = 0x80 | len;
  } else if (len < 65536) {
    hdr = Buffer.alloc(4);
    hdr[1] = 0x80 | 126;
    hdr.writeUInt16BE(len, 2);
  } else {
    hdr = Buffer.alloc(10);
    hdr[1] = 0x80 | 127;
    hdr.writeBigUInt64BE(BigInt(len), 2);
  }
  hdr[0] = 0x80 | opcode;
  const mask = crypto.randomBytes(4);
  const body = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) body[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([hdr, mask, body]);
}

class TestWS extends EventEmitter {
  constructor(url) {
    super();
    this.url = new URL(url);
    this.socket = null;
    this.closed = false;
    this.closeCode = null;
    this._buf = Buffer.alloc(0);
    this.on('error', () => {});
  }

  connect(timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const socket = net.connect(Number(this.url.port), this.url.hostname);
      this.socket = socket;
      const key = crypto.randomBytes(16).toString('base64');
      let upgraded = false;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { socket.destroy(); } catch (e) { /* ignore */ }
        reject(new Error('connect timeout'));
      }, timeoutMs);

      socket.on('connect', () => {
        socket.write(
          'GET ' + this.url.pathname + ' HTTP/1.1\r\n' +
          'Host: ' + this.url.host + '\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          'Sec-WebSocket-Key: ' + key + '\r\n' +
          'Sec-WebSocket-Version: 13\r\n\r\n'
        );
      });

      socket.on('data', (chunk) => {
        this._buf = Buffer.concat([this._buf, chunk]);
        if (!upgraded) {
          const idx = this._buf.indexOf('\r\n\r\n');
          if (idx === -1) return;
          const head = this._buf.subarray(0, idx).toString('latin1');
          this._buf = this._buf.subarray(idx + 4);
          if (!/^HTTP\/1\.1 101/.test(head)) {
            if (!settled) { settled = true; clearTimeout(timer); reject(new Error('handshake failed: ' + head.split('\r\n')[0])); }
            socket.destroy();
            return;
          }
          // Strict check, like a real browser: the server must prove it read RFC 6455.
          const expectAccept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
          if (head.indexOf('Sec-WebSocket-Accept: ' + expectAccept) === -1) {
            if (!settled) { settled = true; clearTimeout(timer); reject(new Error('bad Sec-WebSocket-Accept value from server')); }
            socket.destroy();
            return;
          }
          upgraded = true;
          if (!settled) { settled = true; clearTimeout(timer); resolve(this); }
        }
        this._drain();
      });

      socket.on('close', () => {
        this.closed = true;
        if (!settled) { settled = true; clearTimeout(timer); reject(new Error('closed before handshake')); }
        this.emit('close');
      });
      socket.on('error', (err) => {
        if (!settled) { settled = true; clearTimeout(timer); reject(err); }
        this.emit('error', err);
      });
    });
  }

  _drain() {
    for (;;) {
      const buf = this._buf;
      if (buf.length < 2) return;
      const op = buf[0] & 0x0f;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      if (buf.length < off + len) return;
      const payload = Buffer.from(buf.subarray(off, off + len));
      this._buf = buf.subarray(off + len);
      if (op === 0x1) this.emit('message', payload.toString('utf8'));
      else if (op === 0x9) this._write(0xA, payload);
      else if (op === 0x8) {
        this.closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        try { this.socket.end(); } catch (e) { /* ignore */ }
        this.emit('serverclose', this.closeCode);
      }
    }
  }

  _write(op, payload) {
    if (this.closed || !this.socket || this.socket.destroyed) return;
    try { this.socket.write(encodeMasked(op, payload)); } catch (e) { /* ignore */ }
  }

  send(obj) {
    this._write(0x1, Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8'));
  }

  sendRaw(text) {
    this._write(0x1, Buffer.from(text, 'utf8'));
  }

  close(code = 1000) {
    if (this.closed) return;
    const p = Buffer.alloc(2);
    p.writeUInt16BE(code, 0);
    this._write(0x8, p);
    try { this.socket.end(); } catch (e) { /* ignore */ }
    this.closed = true;
    setTimeout(() => { try { this.socket.destroy(); } catch (e) { /* ignore */ } }, 100).unref();
  }
}

module.exports = { TestWS };
