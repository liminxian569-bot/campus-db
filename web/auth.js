const crypto = require('crypto');
const path = require('path');
const bcrypt = require('bcryptjs');
const session = require('express-session');
const MemoryStore = require('memorystore')(session);

const DUMMY_HASH = `pbkdf2_sha256$600000$${crypto.randomBytes(16).toString('hex')}$${crypto.randomBytes(32).toString('hex')}`;

function pbkdf2(password, salt, iter) {
  return new Promise((resolve, reject) => crypto.pbkdf2(password, salt, iter, 32, 'sha256', (e, k) => (e ? reject(e) : resolve(k))));
}

async function verifyPassword(password, stored) {
  const s = String(stored || '');
  const m = s.match(/^pbkdf2_sha256\$(\d+)\$([0-9A-Fa-f]{32})\$([0-9A-Fa-f]{64})$/);
  if (m) {
    const iter = Number(m[1]);
    if (iter < 1000 || iter > 5000000) return false;
    const key = await pbkdf2(Buffer.from(password, 'utf8'), Buffer.from(m[2], 'hex'), iter);
    return crypto.timingSafeEqual(key, Buffer.from(m[3], 'hex'));
  }
  if (/^\$2[aby]\$/.test(s)) return bcrypt.compare(password, s);
  return false;
}
const GENERIC_FAIL = '姓名或密碼不正確';
const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_NAME = 5;
const MAX_PER_IP = 20;

function normName(v) {
  return String(v || '').normalize('NFC').trim();
}

function createLimiter() {
  const hits = new Map();
  const bump = (key) => {
    const now = Date.now();
    const h = hits.get(key);
    if (!h || now - h.start > WINDOW_MS) hits.set(key, { start: now, n: 1 });
    else h.n += 1;
  };
  const count = (key) => {
    const h = hits.get(key);
    if (!h) return 0;
    if (Date.now() - h.start > WINDOW_MS) { hits.delete(key); return 0; }
    return h.n;
  };
  setInterval(() => { for (const k of hits.keys()) count(k); }, WINDOW_MS).unref();
  return {
    blocked: (ip, name) => count(`ip:${ip}`) >= MAX_PER_IP || count(`name:${name.toLowerCase()}`) >= MAX_PER_NAME,
    fail: (ip, name) => { bump(`ip:${ip}`); bump(`name:${name.toLowerCase()}`); },
    clear: (name) => hits.delete(`name:${name.toLowerCase()}`),
  };
}

function sameOrigin(req) {
  const origin = req.get('origin');
  if (!origin) {
    const ref = req.get('referer');
    if (!ref) return true;
    try { return new URL(ref).host === req.get('host'); } catch (e) { return false; }
  }
  try { return new URL(origin).host === req.get('host'); } catch (e) { return false; }
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

module.exports = function mountAuth(app, poolPromise, sql) {
  let secret = process.env.SESSION_SECRET || '';
  if (secret.length < 32) {
    secret = crypto.randomBytes(32).toString('hex');
    console.warn('提醒：web/.env 沒有設定 SESSION_SECRET（至少 32 個字元），本次使用隨機密鑰，伺服器重新啟動後所有人需重新登入。');
  }
  const hours = Number(process.env.SESSION_MAX_AGE_HOURS) > 0 ? Number(process.env.SESSION_MAX_AGE_HOURS) : 8;
  const maxAge = hours * 3600 * 1000;

  app.use(session({
    name: 'campus.sid',
    secret,
    store: new MemoryStore({ checkPeriod: 10 * 60 * 1000, ttl: maxAge }),
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: { httpOnly: true, sameSite: 'lax', secure: 'auto', maxAge },
  }));

  const limiter = createLimiter();
  const activeCache = new Map();
  const pub = path.join(__dirname, 'public');

  async function accountActive(accountId) {
    const hit = activeCache.get(accountId);
    if (hit && Date.now() - hit.at < 10000) return hit.row;
    const pool = await poolPromise;
    const r = await pool.request().input('account_id', sql.Int, accountId).execute('sp_GetSessionAccount');
    const row = r.recordset[0] && r.recordset[0].is_active ? r.recordset[0] : null;
    activeCache.set(accountId, { at: Date.now(), row });
    return row;
  }

  async function loadAuth(req) {
    const a = req.session && req.session.auth;
    if (!a) return null;
    const row = await accountActive(a.accountId);
    if (!row) return null;
    return { accountId: row.account_id, username: row.username };
  }

  app.get('/login', async (req, res, next) => {
    try {
      if (await loadAuth(req)) return res.redirect('/');
      res.set('Cache-Control', 'no-store');
      res.sendFile(path.join(pub, 'login.html'));
    } catch (e) { next(e); }
  });
  app.get('/login.html', (req, res) => res.redirect('/login'));

  app.post('/api/auth/login', async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).json({ error: '請從系統的登入頁面登入' });
    const b = req.body || {};
    const username = normName(b.username);
    const password = typeof b.password === 'string' ? b.password : '';
    if (!username || !password) return res.status(400).json({ error: '請輸入姓名與密碼' });
    const ip = req.ip || 'unknown';
    if (limiter.blocked(ip, username)) return res.status(429).json({ error: '登入失敗次數過多，請 15 分鐘後再試' });
    try {
      let acc = null;
      if (username.length <= 50 && password.length <= 200) {
        const pool = await poolPromise;
        const r = await pool.request().input('username', sql.NVarChar(50), username).execute('sp_GetLoginAccount');
        acc = r.recordset[0] || null;
      }
      const ok = await verifyPassword(password.slice(0, 200), acc ? acc.password_hash : DUMMY_HASH);
      if (!acc || !ok || !acc.is_active) {
        limiter.fail(ip, username);
        return res.status(401).json({ error: GENERIC_FAIL });
      }
      limiter.clear(username);
      req.session.regenerate(async (err) => {
        if (err) return res.status(500).json({ error: '登入失敗，請再試一次' });
        req.session.auth = {
          accountId: acc.account_id,
          username: acc.username,
          csrf: crypto.randomBytes(32).toString('hex'),
          aiOwner: crypto.randomUUID(),
          at: Date.now(),
        };
        activeCache.delete(acc.account_id);
        try {
          const pool = await poolPromise;
          await pool.request().input('account_id', sql.Int, acc.account_id).execute('sp_RecordLogin');
        } catch (e) { console.error('無法記錄登入時間：', e.message); }
        req.session.save((e2) => {
          if (e2) return res.status(500).json({ error: '登入失敗，請再試一次' });
          res.json({ ok: true, username: acc.username });
        });
      });
    } catch (err) {
      console.error('登入時資料庫錯誤：', err.message);
      const num = err.number || (err.originalError && err.originalError.info && err.originalError.info.number);
      const hint = num === 2812 ? '資料庫還沒有帳號功能，請先在 SSMS 執行 11_accounts.sql' : '伺服器或資料庫連線錯誤，請稍後再試';
      res.status(500).json({ error: hint });
    }
  });

  app.use('/api', async (req, res, next) => {
    if (req.path === '/auth/login' || req.path === '/health') return next();
    try {
      const auth = await loadAuth(req);
      if (!auth) {
        if (req.session && req.session.auth) req.session.destroy(() => { });
        return res.status(401).json({ error: '請先登入', auth: false });
      }
      req.auth = auth;
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        if (!sameOrigin(req) || !safeEqual(req.get('x-csrf-token'), req.session.auth.csrf)) {
          return res.status(403).json({ error: '安全驗證失敗，請重新整理頁面後再試' });
        }
      }
      next();
    } catch (err) {
      console.error('驗證登入狀態時資料庫錯誤：', err.message);
      res.status(500).json({ error: '伺服器或資料庫連線錯誤' });
    }
  });

  app.get('/api/auth/me', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ username: req.auth.username, csrf: req.session.auth.csrf });
  });

  app.post('/api/auth/logout', (req, res) => {
    const id = req.auth.accountId;
    req.session.destroy(() => {
      activeCache.delete(id);
      res.clearCookie('campus.sid', { httpOnly: true, sameSite: 'lax' });
      res.json({ ok: true });
    });
  });

  app.get(['/', '/index.html'], async (req, res, next) => {
    try {
      if (!(await loadAuth(req))) return res.redirect('/login');
      res.set('Cache-Control', 'no-store');
      res.sendFile(path.join(pub, 'index.html'));
    } catch (e) { next(e); }
  });

  return { aiOwner: (req) => req.session.auth.aiOwner };
};
