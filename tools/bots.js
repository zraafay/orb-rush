'use strict';
// Helper for manual testing: connects N scripted players to a running server.
// They join the open lobby, ready up, and chase gems + dash at rivals.
// Usage: node tools/bots.js [port] [name1,name2,...] [host]

const { TestWS } = require('./wsclient.js');

const PORT = Number(process.argv[2] || 3000);
const names = (process.argv[3] || 'Bea,Cy,Dax').split(',');
const HOST = process.argv[4] || '127.0.0.1';

(async () => {
  const clients = [];
  for (const name of names) {
    const ws = new TestWS('ws://' + HOST + ':' + PORT + '/ws');
    await ws.connect();
    const c = { name, ws, id: null, state: null };
    ws.on('message', (t) => {
      let m;
      try { m = JSON.parse(t); } catch (e) { return; }
      if (m.type === 'welcome') {
        c.id = m.you.id;
        console.log('[' + name + '] joined as ' + c.id.slice(0, 6));
        ws.send({ type: 'ready', ready: true });
      } else if (m.type === 'state') {
        c.state = m;
      } else if (m.type === 'game_start') {
        console.log('[' + name + '] match started');
      } else if (m.type === 'game_end') {
        console.log('[' + name + '] results: ' + m.results.map((r) => r.name + ' ' + r.score).join(', '));
      } else if (m.type === 'error') {
        console.log('[' + name + '] error: ' + m.code + ' ' + m.message);
      }
    });
    ws.send({ type: 'join', name });
    clients.push(c);
  }

  setInterval(() => {
    for (const c of clients) {
      const st = c.state;
      if (!st || st.phase !== 'playing' || !c.id) continue;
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
      if (best && bd > 0.1) {
        dx = (best[1] - me[1]) / bd;
        dy = (best[2] - me[2]) / bd;
      }
      for (const o of st.p) {
        if (o[0] === c.id) continue;
        const d = Math.hypot(o[1] - me[1], o[2] - me[2]);
        if (d < 120 && d > 10) {
          dx = (o[1] - me[1]) / d;
          dy = (o[2] - me[2]) / d;
          if ((me[3] & 9) === 9) dash = true;
        }
      }
      c.ws.send({ type: 'input', x: dx, y: dy, dash });
    }
  }, 90);
})();
