'use strict';
/*
 * ─────────────────────────────────────────────────────────────
 *  مار آنلاین — سرور بازی چندنفره
 *  بدون هیچ وابستگی خارجی (فقط Node.js نسخهٔ ۱۴ یا بالاتر)
 *
 *  اجرا :  node server.js
 *  آدرس :  http://IP-سرور:3000
 *
 *  تنظیمات اختیاری (متغیر محیطی):
 *    PORT         پورت سرور                       (پیش‌فرض 3000)
 *    HOST         آدرس شنود                       (پیش‌فرض 0.0.0.0)
 *    GRID         اندازهٔ زمین بازی (GRID×GRID)    (پیش‌فرض 40)
 *    TICK_MS      فاصلهٔ هر حرکت به میلی‌ثانیه      (پیش‌فرض 120 — کمتر = سریع‌تر)
 *    MIN_PLAYERS  پر کردن زمین با ربات تا این تعداد بازیکن (پیش‌فرض 0 = بدون ربات)
 *    MAX_PLAYERS  حداکثر مارِ هم‌زمان در زمین        (پیش‌فرض 30)
 * ─────────────────────────────────────────────────────────────
 */

const http = require('http');
const os = require('os');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

/* ═══════════════════════ تنظیمات ═══════════════════════ */
function envInt(name, def, min, max) {
  const v = parseInt(process.env[name], 10);
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;
}
const PORT = envInt('PORT', 3000, 1, 65535);
const HOST = process.env.HOST || '0.0.0.0';
const GRID = envInt('GRID', 40, 20, 100);
const W = GRID;
const H = GRID;
const CELLS = W * H;
const TICK_MS = envInt('TICK_MS', 120, 50, 400);
const MIN_PLAYERS = envInt('MIN_PLAYERS', 0, 0, 20); // 0 = بدون ربات
const MAX_SNAKES = envInt('MAX_PLAYERS', 30, 2, 100);
const MAX_CLIENTS = envInt('MAX_CLIENTS', 300, 1, 5000);

const DX = [0, 1, 0, -1]; // 0=بالا 1=راست 2=پایین 3=چپ
const DY = [-1, 0, 1, 0];
const INIT_LEN = 4;
const SCORE_FOOD = 10;
const SCORE_KILL = 50;
const PALETTE_SIZE = 12;
const NAME_MAX = 14;
const FOOD_CAP = Math.max(40, Math.floor(CELLS * 0.1));
const FOOD_RESYNC = 60; // هر چند تیک، فهرست کامل غذا دوباره فرستاده می‌شود

function rnd(n) {
  return Math.floor(Math.random() * n);
}
function logError(where, e) {
  console.error('[خطا] ' + where + ': ' + (e && e.stack ? e.stack : e));
}

/* ═══════════════════ WebSocket (RFC 6455) ═══════════════════ */
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 4096; // بیشترین اندازهٔ پیام ورودی از کلاینت
const MAX_BUFFERED = 1024 * 1024; // کلاینتِ خیلی کند: فریم‌های بازی حذف می‌شوند
const KILL_BUFFERED = 8 * 1024 * 1024; // و اگر باز هم عقب بماند، قطع می‌شود

function makeFrame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) {
    head = Buffer.alloc(2);
    head[1] = len;
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[1] = 127;
    head.writeUInt32BE(0, 2);
    head.writeUInt32BE(len, 6);
  }
  head[0] = 0x80 | opcode;
  return Buffer.concat([head, payload]);
}

class WSConn {
  constructor(socket, onMessage, onClose) {
    this.socket = socket;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.buf = Buffer.alloc(0);
    this.fragOp = 0;
    this.frags = [];
    this.fragLen = 0;
    this.closing = false;
    this.closed = false;
    this.isAlive = true;
    this.winStart = Date.now();
    this.winCount = 0;
    this.player = null;

    socket.on('data', (d) => this._onData(d));
    socket.on('end', () => {
      try {
        socket.end();
      } catch (e) {
        /* ignore */
      }
    });
    socket.on('error', () => this.terminate());
    socket.on('close', () => this._finish());
  }

  _finish() {
    if (this.closed) return;
    this.closed = true;
    this.closing = true;
    try {
      this.onClose(this);
    } catch (e) {
      logError('onClose', e);
    }
  }

  terminate() {
    this.closing = true;
    try {
      this.socket.destroy();
    } catch (e) {
      /* ignore */
    }
    this._finish();
  }

  close(code) {
    if (this.closing || this.closed) return;
    this.closing = true;
    try {
      const p = Buffer.alloc(2);
      p.writeUInt16BE(code || 1000, 0);
      this.socket.write(makeFrame(0x8, p));
      this.socket.end();
    } catch (e) {
      /* ignore */
    }
    const t = setTimeout(() => this.terminate(), 2000);
    if (t.unref) t.unref();
    this._finish(); // بازیکن همین حالا از بازی خارج می‌شود
  }

  sendFrame(frame) {
    if (this.closing || this.closed) return false;
    const s = this.socket;
    if (s.destroyed || !s.writable) return false;
    const buffered = s.writableLength || 0;
    if (buffered > KILL_BUFFERED) {
      this.terminate();
      return false;
    }
    if (buffered > MAX_BUFFERED) return false;
    try {
      s.write(frame);
    } catch (e) {
      this.terminate();
      return false;
    }
    return true;
  }

  sendText(str) {
    return this.sendFrame(makeFrame(0x1, Buffer.from(str, 'utf8')));
  }

  _onData(chunk) {
    if (this.closing || this.closed) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    try {
      while (!this.closing && this._parseFrame()) {
        /* ادامه تا آخرین فریمِ کامل */
      }
    } catch (e) {
      this.close(1002);
      return;
    }
    if (this.buf.length > MAX_PAYLOAD * 4) this.close(1009);
  }

  _parseFrame() {
    const buf = this.buf;
    if (buf.length < 2) return false;
    const b0 = buf[0];
    const b1 = buf[1];
    const fin = (b0 & 0x80) !== 0;
    const op = b0 & 0x0f;
    if ((b0 & 0x70) !== 0 || (b1 & 0x80) === 0) {
      this.close(1002); // RSV نامعتبر یا فریمِ بدون mask
      return false;
    }
    let len = b1 & 0x7f;
    let off = 2;
    if (len === 126) {
      if (buf.length < 4) return false;
      len = buf.readUInt16BE(2);
      off = 4;
    } else if (len === 127) {
      if (buf.length < 10) return false;
      if (buf.readUInt32BE(2) !== 0) {
        this.close(1009);
        return false;
      }
      len = buf.readUInt32BE(6);
      off = 10;
    }
    if (len > MAX_PAYLOAD) {
      this.close(1009);
      return false;
    }
    if (op >= 0x8 && (!fin || len > 125)) {
      this.close(1002);
      return false;
    }
    const total = off + 4 + len;
    if (buf.length < total) return false;
    const payload = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) payload[i] = buf[off + 4 + (i)] ^ buf[off + (i & 3)];
    this.buf = buf.subarray(total);
    this._frame(fin, op, payload);
    return true;
  }

  _frame(fin, op, payload) {
    this.isAlive = true;
    switch (op) {
      case 0x8: // close
        this.close(1000);
        break;
      case 0x9: // ping
        this.sendFrame(makeFrame(0xa, payload));
        break;
      case 0xa: // pong
        break;
      case 0x1: // text
      case 0x2: // binary
        if (this.fragOp) {
          this.close(1002);
        } else if (fin) {
          this._deliver(op, payload);
        } else {
          this.fragOp = op;
          this.frags = [payload];
          this.fragLen = payload.length;
        }
        break;
      case 0x0: // continuation
        if (!this.fragOp) {
          this.close(1002);
          break;
        }
        this.fragLen += payload.length;
        if (this.fragLen > MAX_PAYLOAD) {
          this.close(1009);
          break;
        }
        this.frags.push(payload);
        if (fin) {
          const full = Buffer.concat(this.frags);
          const o = this.fragOp;
          this.fragOp = 0;
          this.frags = [];
          this.fragLen = 0;
          this._deliver(o, full);
        }
        break;
      default:
        this.close(1002);
    }
  }

  _deliver(op, data) {
    if (op !== 0x1) return; // فقط پیام متنی
    const now = Date.now();
    if (now - this.winStart >= 1000) {
      this.winStart = now;
      this.winCount = 0;
    }
    this.winCount++;
    if (this.winCount > 400) {
      this.close(1008);
      return;
    }
    if (this.winCount > 120) return; // اسپم: نادیده گرفته می‌شود
    try {
      this.onMessage(this, data.toString('utf8'));
    } catch (e) {
      logError('message', e);
    }
  }
}

const conns = new Set();

/* ═══════════════════════ وضعیت بازی ═══════════════════════ */
const players = new Map(); // id → player (انسان یا ربات)
const foodSet = new Set(); // شمارهٔ خانه‌های دارای غذا
const occ = new Int32Array(CELLS); // خانه → شناسهٔ مارِ ساکن (۰ = خالی)
const bodyOwner = new Int32Array(CELLS); // موقت در هر تیک
const headCount = new Uint8Array(CELLS); // موقت در هر تیک
let nextId = 1;
let tick = 0;
let foodDirty = true;
let rosterDirty = false;
let clientCount = 0;

function newPlayer(bot, conn) {
  return {
    id: nextId++,
    bot: bot,
    conn: conn || null,
    name: '',
    color: 0,
    named: false,
    alive: false,
    body: [], // شمارهٔ خانه‌ها؛ اولی سر است
    dir: 0,
    queue: [],
    score: 0,
    kills: 0,
    lastJoin: 0,
    respawnAt: 0,
  };
}

function cleanName(s) {
  if (typeof s !== 'string') return '';
  if (s.normalize) s = s.normalize('NFC');
  // کاراکترهای کنترلی و جهت‌دهندهٔ متن حذف می‌شوند (نیم‌فاصلهٔ U+200C مجاز است)
  s = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  return Array.from(s).slice(0, NAME_MAX).join('').trim();
}

function pickColor(want, selfId) {
  const used = new Set();
  for (const q of players.values()) if (q.alive && q.id !== selfId) used.add(q.color);
  for (let i = 0; i < PALETTE_SIZE; i++) {
    const c = (want + i) % PALETTE_SIZE;
    if (!used.has(c)) return c;
  }
  return want;
}

function aliveCount() {
  let n = 0;
  for (const p of players.values()) if (p.alive) n++;
  return n;
}

function rosterList() {
  const l = [];
  for (const p of players.values()) if (p.named) l.push([p.id, p.name, p.color, p.bot ? 1 : 0]);
  return l;
}

/* ── ساخت و حذف مار ── */
function areaFree(cx, cy, r) {
  for (let y = cy - r; y <= cy + r; y++) {
    if (y < 0 || y >= H) continue;
    for (let x = cx - r; x <= cx + r; x++) {
      if (x < 0 || x >= W) continue;
      if (occ[y * W + x] !== 0) return false;
    }
  }
  return true;
}

function spawnSnake(p) {
  const AHEAD = 7; // مسیر خالی جلوی سر
  for (let attempt = 0; attempt < 80; attempt++) {
    const r = attempt < 50 ? 2 : 1; // در تلاش‌های آخر شرط‌ها سهل‌تر می‌شود
    const x = 4 + rnd(W - 8);
    const y = 4 + rnd(H - 8);
    const d0 = rnd(4);
    for (let k = 0; k < 4; k++) {
      const d = (d0 + k) & 3;
      let ok = true;
      for (let s = -(INIT_LEN - 1); s <= AHEAD && ok; s++) {
        const cx = x + DX[d] * s;
        const cy = y + DY[d] * s;
        if (cx < 1 || cy < 1 || cx > W - 2 || cy > H - 2 || !areaFree(cx, cy, r)) ok = false;
      }
      if (!ok) continue;
      const body = [];
      for (let s = 0; s < INIT_LEN; s++) body.push((y - DY[d] * s) * W + (x - DX[d] * s));
      p.body = body;
      p.dir = d;
      p.queue = [];
      p.score = 0;
      p.kills = 0;
      p.alive = true;
      for (let i = 0; i < body.length; i++) {
        occ[body[i]] = p.id;
        if (foodSet.delete(body[i])) foodDirty = true;
      }
      return true;
    }
  }
  return false;
}

function removeFromGrid(p) {
  for (let i = 0; i < p.body.length; i++) if (occ[p.body[i]] === p.id) occ[p.body[i]] = 0;
}

function dropPellets(body) {
  for (let i = 0; i < body.length; i += 2) {
    const c = body[i];
    if (occ[c] === 0 && !foodSet.has(c) && foodSet.size < FOOD_CAP) {
      foodSet.add(c);
      foodDirty = true;
    }
  }
}

function rebuildOcc() {
  occ.fill(0);
  for (const p of players.values()) {
    if (!p.alive) continue;
    for (let i = 0; i < p.body.length; i++) occ[p.body[i]] = p.id;
  }
}

function ensureFood(aliveN) {
  const target = Math.min(70, 8 + 3 * aliveN);
  let guard = 0;
  while (foodSet.size < target && guard++ < 300) {
    const c = (1 + rnd(H - 2)) * W + (1 + rnd(W - 2));
    if (occ[c] === 0 && !foodSet.has(c)) {
      foodSet.add(c);
      foodDirty = true;
    }
  }
}

function enqueueDir(p, d) {
  const last = p.queue.length ? p.queue[p.queue.length - 1] : p.dir;
  if (d === last || d === ((last + 2) & 3)) return; // تکراری یا برگشت ۱۸۰ درجه
  if (p.queue.length >= 3) return;
  p.queue.push(d);
}

/* ── ربات‌ها ── */
const BOT_NAMES = [
  'سهراب', 'رستم', 'آرش', 'بهرام', 'کیان', 'مهسا', 'شیدا', 'پریا', 'نیلوفر', 'کاوه',
  'دارا', 'سیاوش', 'آیدا', 'ماهان', 'پارسا', 'یلدا', 'کوروش', 'مانی', 'سیمرغ', 'زال',
];
const visit = new Uint32Array(CELLS);
const floodQ = new Int32Array(CELLS);
let visitStamp = 0;

function flood(sx, sy, limit) {
  visitStamp++;
  let qh = 0;
  let qt = 0;
  const s = sy * W + sx;
  floodQ[qt++] = s;
  visit[s] = visitStamp;
  let count = 0;
  while (qh < qt && count < limit) {
    const c = floodQ[qh++];
    count++;
    const x = c % W;
    const y = (c / W) | 0;
    let n;
    if (x > 0) {
      n = c - 1;
      if (occ[n] === 0 && visit[n] !== visitStamp) {
        visit[n] = visitStamp;
        floodQ[qt++] = n;
      }
    }
    if (x < W - 1) {
      n = c + 1;
      if (occ[n] === 0 && visit[n] !== visitStamp) {
        visit[n] = visitStamp;
        floodQ[qt++] = n;
      }
    }
    if (y > 0) {
      n = c - W;
      if (occ[n] === 0 && visit[n] !== visitStamp) {
        visit[n] = visitStamp;
        floodQ[qt++] = n;
      }
    }
    if (y < H - 1) {
      n = c + W;
      if (occ[n] === 0 && visit[n] !== visitStamp) {
        visit[n] = visitStamp;
        floodQ[qt++] = n;
      }
    }
  }
  return count;
}

function botThink(p) {
  const head = p.body[0];
  const hx = head % W;
  const hy = (head / W) | 0;
  const len = p.body.length;

  let fx = -1;
  let fy = -1;
  let fd = 1e9;
  for (const c of foodSet) {
    const x = c % W;
    const y = (c / W) | 0;
    const d = Math.abs(x - hx) + Math.abs(y - hy);
    if (d < fd) {
      fd = d;
      fx = x;
      fy = y;
    }
  }

  let best = p.dir;
  let bestScore = -1e9;
  const lim = Math.min(70, len + 14);
  for (let k = 0; k < 3; k++) {
    const d = k === 0 ? p.dir : k === 1 ? (p.dir + 3) & 3 : (p.dir + 1) & 3;
    const nx = hx + DX[d];
    const ny = hy + DY[d];
    if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
    const c = ny * W + nx;
    if (occ[c] !== 0) continue;
    let sc = 0;
    const space = flood(nx, ny, lim);
    sc += space * 1.5;
    if (space < Math.min(lim, len)) sc -= 300; // احتمالِ بن‌بست
    for (const q of players.values()) {
      if (!q.alive || q === p) continue;
      const qh = q.body[0];
      const dist = Math.abs((qh % W) - nx) + Math.abs(((qh / W) | 0) - ny);
      if (dist <= 1) sc -= 120;
      else if (dist === 2) sc -= 15;
    }
    if (fd < 1e9) {
      sc -= (Math.abs(fx - nx) + Math.abs(fy - ny)) * 2;
      if (foodSet.has(c)) sc += 25;
    }
    if (k === 0) sc += 1.5;
    if (Math.min(nx, ny, W - 1 - nx, H - 1 - ny) === 0) sc -= 4;
    sc += Math.random() * 2;
    if (sc > bestScore) {
      bestScore = sc;
      best = d;
    }
  }
  p.queue.length = 0;
  if (best !== p.dir) p.queue.push(best);
}

function addBot() {
  const p = newPlayer(true, null);
  p.name = '🤖 ' + BOT_NAMES[rnd(BOT_NAMES.length)];
  p.named = true;
  p.color = pickColor(rnd(PALETTE_SIZE), p.id);
  players.set(p.id, p);
  rosterDirty = true;
  if (!spawnSnake(p)) p.respawnAt = tick + 10;
}

function removeBot(p) {
  if (p.alive) {
    removeFromGrid(p);
    dropPellets(p.body);
    p.alive = false;
    p.body = [];
  }
  players.delete(p.id);
  rosterDirty = true;
}

function manageBots() {
  let humansPlaying = 0;
  const bots = [];
  for (const p of players.values()) {
    if (p.bot) bots.push(p);
    else if (p.named) humansPlaying++;
  }
  const want = clientCount > 0 ? Math.max(0, Math.min(MIN_PLAYERS - humansPlaying, MAX_SNAKES - 1)) : 0;
  while (bots.length < want) {
    addBot();
    bots.push(null);
  }
  if (bots.length > want) {
    const real = bots.filter(Boolean);
    real.sort((a, b) => (a.alive ? 1 : 0) - (b.alive ? 1 : 0)); // اول ربات‌های مرده
    for (let i = 0; i < real.length && bots.length - i > want; i++) removeBot(real[i]);
  }
}

/* ── ارتباط با کلاینت‌ها ── */
function broadcast(str) {
  if (!conns.size) return;
  const frame = makeFrame(0x1, Buffer.from(str, 'utf8'));
  for (const c of conns) c.sendFrame(frame);
}

function encodeBody(b) {
  // فقط نقطهٔ شروع، گوشه‌ها و دم فرستاده می‌شود (حجم کمتر)
  const n = b.length;
  const out = [b[0]];
  for (let i = 1; i < n; i++) {
    if (i === n - 1 || b[i] - b[i - 1] !== b[i + 1] - b[i]) out.push(b[i]);
  }
  return out;
}

function snapshotJSON() {
  const list = [];
  for (const p of players.values()) {
    if (p.alive) list.push({ i: p.id, s: p.score, b: encodeBody(p.body) });
  }
  const m = { t: 's', n: tick, p: list };
  if (foodDirty || tick % FOOD_RESYNC === 0) {
    m.f = Array.from(foodSet);
    foodDirty = false;
  }
  return JSON.stringify(m);
}

/* ═══════════════════════ یک تیک بازی ═══════════════════════ */
function step() {
  tick++;
  manageBots();

  for (const p of players.values()) {
    if (p.bot && !p.alive && tick >= p.respawnAt) {
      if (!spawnSnake(p)) p.respawnAt = tick + 10;
    }
  }

  const alive = [];
  for (const p of players.values()) if (p.alive) alive.push(p);
  for (const p of alive) if (p.bot) botThink(p);

  // ۱) جهت و خانهٔ بعدیِ سر
  const mv = [];
  for (const p of alive) {
    if (p.queue.length) p.dir = p.queue.shift();
    const head = p.body[0];
    const nx = (head % W) + DX[p.dir];
    const ny = ((head / W) | 0) + DY[p.dir];
    mv.push({
      p: p,
      cell: -1,
      wall: nx < 0 || ny < 0 || nx >= W || ny >= H,
      nx: nx,
      ny: ny,
      ate: false,
      dead: false,
      reason: '',
      killer: 0,
    });
  }

  // ۲) حرکت؛ دم فقط وقتی غذا نخورده جلو می‌آید
  for (const m of mv) {
    if (m.wall) continue;
    m.cell = m.ny * W + m.nx;
    m.ate = foodSet.has(m.cell);
    m.p.body.unshift(m.cell);
    if (!m.ate) m.p.body.pop();
  }

  // ۳) نقشهٔ اشغال پس از حرکتِ همه
  bodyOwner.fill(0);
  headCount.fill(0);
  for (const m of mv) {
    const b = m.p.body;
    for (let i = m.wall ? 0 : 1; i < b.length; i++) bodyOwner[b[i]] = m.p.id;
    if (!m.wall) headCount[b[0]]++;
  }

  // ۴) برخوردها (همه هم‌زمان بررسی می‌شوند تا ترتیب بازیکنان اثری نداشته باشد)
  for (const m of mv) {
    if (m.wall) {
      m.dead = true;
      m.reason = 'wall';
      continue;
    }
    const o = bodyOwner[m.cell];
    if (o !== 0) {
      m.dead = true;
      if (o === m.p.id) m.reason = 'self';
      else {
        m.reason = 'snake';
        m.killer = o;
      }
    } else if (headCount[m.cell] > 1) {
      m.dead = true;
      m.reason = 'head';
      for (const q of mv) {
        if (q !== m && !q.wall && q.cell === m.cell) {
          m.killer = q.p.id;
          break;
        }
      }
    }
  }

  // ۵) بازماندگان غذا می‌خورند
  const deadIds = new Set();
  for (const m of mv) if (m.dead) deadIds.add(m.p.id);
  for (const m of mv) {
    if (!m.dead && m.ate) {
      foodSet.delete(m.cell);
      foodDirty = true;
      m.p.score += SCORE_FOOD;
    }
  }

  // ۶) امتیاز شکار برای کسی که هنوز زنده است
  for (const m of mv) {
    if (m.dead && m.reason === 'snake') {
      const k = players.get(m.killer);
      if (k && k.alive && !deadIds.has(k.id)) {
        k.score += SCORE_KILL;
        k.kills++;
      }
    }
  }

  // ۷) حذف مرده‌ها، تبدیل بدن به غذا
  const events = [];
  const deadBodies = [];
  for (const m of mv) {
    if (!m.dead) continue;
    const p = m.p;
    const other = m.killer ? players.get(m.killer) : null;
    const by = other ? other.name : null;
    events.push({ p: p, reason: m.reason, by: by, otherId: m.killer, score: p.score, len: p.body.length, kills: p.kills });
    deadBodies.push(p.body);
    p.alive = false;
    p.body = [];
    p.queue = [];
    if (p.bot) p.respawnAt = tick + 15 + rnd(25);
  }
  rebuildOcc();
  for (const b of deadBodies) dropPellets(b);

  ensureFood(alive.length - events.length);

  // ۸) ارسال: فهرست بازیکنان ← رویدادها ← تصویر لحظه‌ای
  if (rosterDirty) {
    rosterDirty = false;
    broadcast(JSON.stringify({ t: 'r', l: rosterList(), o: clientCount }));
  }
  for (const ev of events) {
    const p = ev.p;
    if (p.conn) {
      p.conn.sendText(JSON.stringify({ t: 'd', r: ev.reason, by: ev.by, s: ev.score, l: ev.len, k: ev.kills }));
    }
    // در برخورد سر به سر فقط یک خبر برای هر دو نفر
    if (ev.reason !== 'head' || !ev.otherId || p.id < ev.otherId) {
      broadcast(JSON.stringify({ t: 'f', a: ev.by, b: p.name, r: ev.reason }));
    }
  }
  broadcast(snapshotJSON());
}

function resetWorld() {
  players.clear();
  foodSet.clear();
  occ.fill(0);
  foodDirty = true;
  rosterDirty = false;
}

/* ── حلقهٔ اصلی بازی با اصلاح خودکارِ تأخیر ── */
let loopNext = 0;
let loopErrors = 0;
function loop() {
  if (clientCount > 0) {
    try {
      step();
      loopErrors = 0;
    } catch (e) {
      logError('step', e);
      if (++loopErrors >= 3) emergencyReset();
    }
  }
  loopNext += TICK_MS;
  const now = Date.now();
  if (loopNext < now) loopNext = now; // هیچ‌وقت چند تیک پشت‌سرهم برای جبران اجرا نمی‌شود
  setTimeout(loop, loopNext - now);
}

function emergencyReset() {
  loopErrors = 0;
  logError('بازی به‌خاطر خطای پیاپی ریست شد', 'emergencyReset');
  try {
    for (const p of players.values()) {
      if (p.conn && p.alive) p.conn.sendText(JSON.stringify({ t: 'd', r: 'reset', by: null, s: p.score, l: p.body.length, k: p.kills }));
    }
    for (const p of Array.from(players.values())) {
      if (p.bot) players.delete(p.id);
      else {
        p.alive = false;
        p.body = [];
        p.queue = [];
      }
    }
    foodSet.clear();
    occ.fill(0);
    foodDirty = true;
    rosterDirty = true;
  } catch (e) {
    logError('emergencyReset', e);
  }
}

/* ═══════════════════ پیام‌های کلاینت ═══════════════════ */
function onConnect(conn, req) {
  const p = newPlayer(false, conn);
  conn.player = p;
  players.set(p.id, p);
  conns.add(conn);
  clientCount++;
  rosterDirty = true;
  conn.sendText(
    JSON.stringify({ t: 'w', id: p.id, w: W, h: H, tick: TICK_MS, food: Array.from(foodSet), r: rosterList(), o: clientCount })
  );
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '?').toString().split(',')[0].trim();
  console.log('+ اتصال جدید از ' + ip + '  (آنلاین: ' + clientCount + ')');
}

function onClose(conn) {
  conns.delete(conn);
  const p = conn.player;
  if (!p) return;
  conn.player = null;
  clientCount = Math.max(0, clientCount - 1);
  if (p.alive) {
    removeFromGrid(p);
    dropPellets(p.body);
    p.alive = false;
    p.body = [];
  }
  p.conn = null;
  players.delete(p.id);
  rosterDirty = true;
  console.log('- قطع شد  (آنلاین: ' + clientCount + ')');
  if (clientCount === 0) resetWorld();
}

function handleJoin(p, m) {
  if (p.alive) return;
  const now = Date.now();
  if (now - p.lastJoin < 500) return;
  p.lastJoin = now;
  if (aliveCount() >= MAX_SNAKES) {
    p.conn.sendText('{"t":"x","m":"full"}');
    return;
  }
  const name = cleanName(m.name) || 'بازیکن ' + p.id;
  const want = Number.isInteger(m.color) && m.color >= 0 && m.color < PALETTE_SIZE ? m.color : rnd(PALETTE_SIZE);
  const color = pickColor(want, p.id);
  if (!spawnSnake(p)) {
    p.conn.sendText('{"t":"x","m":"nospace"}');
    return;
  }
  if (!p.named || p.name !== name || p.color !== color) rosterDirty = true;
  p.name = name;
  p.color = color;
  p.named = true;
}

function onMessage(conn, text) {
  const p = conn.player;
  if (!p) return;
  let m;
  try {
    m = JSON.parse(text);
  } catch (e) {
    return;
  }
  if (!m || typeof m !== 'object') return;
  switch (m.t) {
    case 'm': // حرکت
      if (p.alive && Number.isInteger(m.d) && m.d >= 0 && m.d <= 3) enqueueDir(p, m.d);
      break;
    case 'j': // شروع / بازی دوباره
      handleJoin(p, m);
      break;
    case 'p': // پینگ
      conn.sendText(JSON.stringify({ t: 'q', c: typeof m.c === 'number' && isFinite(m.c) ? m.c : 0 }));
      break;
    default:
      break;
  }
}

/* ═══════════════════════ HTTP ═══════════════════════ */
let htmlBuf = null;
let htmlGz = null;

function loadHtml() {
  const candidates = [path.join(__dirname, 'index.html'), path.join(__dirname, 'public', 'index.html')];
  for (const f of candidates) {
    try {
      htmlBuf = fs.readFileSync(f);
      htmlGz = zlib.gzipSync(htmlBuf, { level: 9 });
      return;
    } catch (e) {
      /* فایل بعدی */
    }
  }
  console.error('✖ فایل index.html کنار server.js پیدا نشد.');
  process.exit(1);
}

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end();
    return;
  }
  if (url === '/' || url === '/index.html') {
    const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const body = gz ? htmlGz : htmlBuf;
    const headers = {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
      Vary: 'Accept-Encoding',
      'X-Content-Type-Options': 'nosniff',
    };
    if (gz) headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  if (url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, online: clientCount, snakes: aliveCount(), uptime: Math.round(process.uptime()) }));
    return;
  }
  if (url === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404');
});

server.on('upgrade', (req, socket) => {
  socket.on('error', () => {});
  const key = req.headers['sec-websocket-key'];
  if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return;
  }
  if (req.headers['sec-websocket-version'] !== '13') {
    socket.end('HTTP/1.1 426 Upgrade Required\r\nSec-WebSocket-Version: 13\r\nConnection: close\r\n\r\n');
    return;
  }
  if (clientCount >= MAX_CLIENTS) {
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
    return;
  }
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
  );
  socket.setNoDelay(true);
  socket.setTimeout(0);
  const conn = new WSConn(socket, onMessage, onClose);
  onConnect(conn, req);
});

server.on('clientError', (err, socket) => {
  try {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    else socket.destroy();
  } catch (e) {
    /* ignore */
  }
});

server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') console.error('✖ پورت ' + PORT + ' از قبل در حال استفاده است. برنامهٔ قبلی را ببند یا PORT دیگری بده.');
  else if (e && e.code === 'EACCES') console.error('✖ اجازهٔ استفاده از پورت ' + PORT + ' را نداری.');
  else logError('server', e);
  process.exit(1);
});

/* ═══════════════════════ اجرا ═══════════════════════ */
function startServer() {
  loadHtml();
  server.listen(PORT, HOST, () => {
    console.log('');
    console.log('🐍  مار آنلاین روشن شد  —  پورت ' + PORT);
    console.log('    زمین ' + W + '×' + H + ' | سرعت هر ' + TICK_MS + 'ms | ' + (MIN_PLAYERS > 0 ? 'ربات‌های پرکننده تا ' + MIN_PLAYERS + ' بازیکن' : 'بدون ربات'));
    console.log('    آدرس‌ها:');
    console.log('      http://localhost:' + PORT);
    try {
      const nets = os.networkInterfaces();
      Object.keys(nets).forEach((k) => {
        (nets[k] || []).forEach((n) => {
          if ((n.family === 'IPv4' || n.family === 4) && !n.internal) console.log('      http://' + n.address + ':' + PORT);
        });
      });
    } catch (e) {
      /* ignore */
    }
    console.log('');
  });

  loopNext = Date.now() + TICK_MS;
  setTimeout(loop, TICK_MS);

  // ضربان قلب: اتصال‌های مرده پاک می‌شوند و پروکسی‌ها اتصال را قطع نمی‌کنند
  setInterval(() => {
    const ping = makeFrame(0x9, Buffer.alloc(0));
    for (const c of Array.from(conns)) {
      if (!c.isAlive) {
        c.terminate();
        continue;
      }
      c.isAlive = false;
      c.sendFrame(ping);
    }
  }, 20000);

  const bye = () => {
    console.log('\nدر حال خاموش شدن…');
    for (const c of Array.from(conns)) c.close(1001);
    server.close();
    setTimeout(() => process.exit(0), 400);
  };
  process.on('SIGINT', bye);
  process.on('SIGTERM', bye);
  process.on('uncaughtException', (e) => logError('uncaughtException', e));
  process.on('unhandledRejection', (e) => logError('unhandledRejection', e));
}

startServer();
