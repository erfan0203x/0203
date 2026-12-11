// سرور بازی مار چندنفره - Node.js + ws
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const W = 40, H = 30;          // اندازه زمین
const TICK_MS = 140;           // سرعت بازی (کمتر = سریع‌تر)
const RESPAWN_MS = 2000;       // زمان زنده شدن دوباره
const MAX_PLAYERS = 20;
const COLORS = ['#e4572e', '#17a398', '#f2a541', '#5b6cff', '#c2409a',
                '#2e933c', '#8d5a97', '#0f8b8d', '#d4a017', '#ef476f',
                '#3a86ff', '#6a994e'];
const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]]; // بالا، راست، پایین، چپ

const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200); return res.end('ok'); }
  fs.readFile(path.join(__dirname, 'index.html'), (err, data) => {
    if (err) { res.writeHead(500); return res.end('index.html not found'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(data);
  });
});

server.on('connection', (sock) => sock.setNoDelay(true));
const wss = new WebSocketServer({ server, perMessageDeflate: false });
const players = new Map();
let foods = [];
let nextId = 1;

const rnd = (n) => Math.floor(Math.random() * n);

function occupied(x, y) {
  for (const p of players.values()) {
    if (!p.alive) continue;
    for (const c of p.body) if (c[0] === x && c[1] === y) return true;
  }
  return foods.some((f) => f[0] === x && f[1] === y);
}

function spawn(p) {
  for (let tries = 0; tries < 200; tries++) {
    const d = rnd(4);
    const hx = 5 + rnd(W - 10), hy = 5 + rnd(H - 10);
    const body = [];
    let ok = true;
    for (let i = 0; i < 3; i++) {
      const x = hx - DIRS[d][0] * i, y = hy - DIRS[d][1] * i;
      if (occupied(x, y)) { ok = false; break; }
      body.push([x, y]);
    }
    if (ok) {
      p.body = body; p.d = d; p.q = []; p.alive = true; p.score = 0;
      return;
    }
  }
}

function fillFoods() {
  const want = 5 + players.size;
  let guard = 0;
  while (foods.length < want && guard++ < 500) {
    const x = rnd(W), y = rnd(H);
    if (!occupied(x, y)) foods.push([x, y]);
  }
}

function tick() {
  const now = Date.now();
  const alive = [];

  for (const p of players.values()) {
    if (!p.alive) {
      if (p.spawned && now >= p.respawnAt) spawn(p);
      continue;
    }
    // اعمال جهت جدید
    while (p.q.length) {
      const nd = p.q.shift();
      if (nd !== (p.d + 2) % 4 && nd !== p.d) { p.d = nd; break; }
    }
    const head = p.body[0];
    const nh = [head[0] + DIRS[p.d][0], head[1] + DIRS[p.d][1]];
    p.body.unshift(nh);
    const fi = foods.findIndex((f) => f[0] === nh[0] && f[1] === nh[1]);
    if (fi >= 0) { foods.splice(fi, 1); p.score++; } else p.body.pop();
    alive.push(p);
  }

  // برخوردها
  const dead = [];
  for (const p of alive) {
    const h = p.body[0];
    let die = h[0] < 0 || h[1] < 0 || h[0] >= W || h[1] >= H;
    if (!die) {
      for (const o of alive) {
        for (let i = 0; i < o.body.length; i++) {
          if (o === p && i === 0) continue;
          if (o.body[i][0] === h[0] && o.body[i][1] === h[1]) { die = true; break; }
        }
        if (die) break;
      }
    }
    if (die) dead.push(p);
  }
  for (const p of dead) {
    // از بدنِ مار مرده کمی غذا باقی می‌ماند
    p.body.forEach((c, i) => {
      if (i % 3 === 1 && c[0] >= 0 && c[1] >= 0 && c[0] < W && c[1] < H &&
          !foods.some((f) => f[0] === c[0] && f[1] === c[1])) foods.push([c[0], c[1]]);
    });
    p.alive = false; p.body = []; p.respawnAt = now + RESPAWN_MS;
    p.best = Math.max(p.best, p.score);
    p.deaths++;
  }

  fillFoods();
  broadcast();
}

function broadcast() {
  const list = [];
  for (const p of players.values()) {
    if (!p.spawned) continue;
    list.push({
      id: p.id, n: p.name, c: p.color, a: p.alive ? 1 : 0,
      s: p.score, b: p.best, B: p.body.flat()
    });
  }
  const msg = JSON.stringify({ t: 's', p: list, f: foods.flat() });
  for (const ws of wss.clients) if (ws.readyState === 1) ws.send(msg);
}

wss.on('connection', (ws) => {
  if (players.size >= MAX_PLAYERS) {
    ws.send(JSON.stringify({ t: 'full' })); return ws.close();
  }
  const id = nextId++;
  const p = {
    id, name: 'بازیکن ' + id, color: COLORS[id % COLORS.length],
    body: [], d: 1, q: [], alive: false, spawned: false,
    score: 0, best: 0, deaths: 0, respawnAt: 0, ws, token: null
  };
  players.set(id, p);
  ws.pid = id; ws.isAlive = true;
  ws.send(JSON.stringify({ t: 'hello', id, w: W, h: H }));

  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'ping') { ws.send(JSON.stringify({ t: 'pong', ts: m.ts })); return; }
    if (m.t === 'join') {
      // اگر همین بازیکن قبلاً وصل بوده، مار قدیمی‌اش حذف شود (جلوگیری از کپی)
      if (m.token) {
        p.token = String(m.token).slice(0, 40);
        for (const [oid, o] of players) {
          if (oid !== id && o.token === p.token) { try { o.ws.terminate(); } catch {} players.delete(oid); }
        }
      }
      p.name = String(m.name || p.name).trim().slice(0, 14) || p.name;
      if (!p.spawned) { p.spawned = true; spawn(p); }
    } else if (m.t === 'dir' && Number.isInteger(m.d) && m.d >= 0 && m.d < 4) {
      if (p.q.length < 2) p.q.push(m.d);
    }
  });
  ws.on('close', () => { players.delete(id); });
});

// حذف اتصال‌های مرده
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false; ws.ping();
  }
}, 10000);

setInterval(tick, TICK_MS);
server.listen(PORT, () => console.log('Snake server on port ' + PORT));
