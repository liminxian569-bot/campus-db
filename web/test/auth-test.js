const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const sql = require('mssql');

const DB_NAME = process.env.TEST_DB_NAME || 'CampusSplitDB_AuthTest';
if (!/test/i.test(DB_NAME)) {
  console.error(`拒絕執行：測試資料庫名稱「${DB_NAME}」不含 Test，為了保護正式資料不執行會寫入的測試。`);
  process.exit(1);
}

const PORT = 3998;
const BASE = `http://127.0.0.1:${PORT}`;
const results = [];
let serverLog = '';
const tag = crypto.randomBytes(3).toString('hex');
const users = {
  a: { name: `登入甲${tag}`, pw: crypto.randomBytes(10).toString('hex') },
  b: { name: `登入乙${tag}`, pw: crypto.randomBytes(10).toString('hex') },
  off: { name: `停用者${tag}`, pw: crypto.randomBytes(10).toString('hex') },
  kick: { name: `踢除者${tag}`, pw: crypto.randomBytes(10).toString('hex') },
  lock: { name: `鎖定者${tag}`, pw: crypto.randomBytes(10).toString('hex') },
};

function check(id, area, name, ok, detail = '') {
  results.push({ id, area, name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  [${area}] ${name}${detail ? ` — ${detail}` : ''}`);
}

async function db() {
  return sql.connect({
    server: process.env.DB_SERVER || 'localhost', port: Number(process.env.DB_PORT) || 1433, database: DB_NAME,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, options: { encrypt: false, trustServerCertificate: true },
  });
}

function startServer() {
  const env = { ...process.env, PORT: String(PORT), DB_NAME, AI_PROVIDER: 'mock', AI_MODE: '', GEMINI_API_KEY: '', SESSION_SECRET: crypto.randomBytes(32).toString('hex') };
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env, cwd: path.join(__dirname, '..') });
  srv.stdout.on('data', (d) => { serverLog += d; });
  srv.stderr.on('data', (d) => { serverLog += d; });
  return srv;
}

async function waitUp() {
  for (let i = 0; i < 50; i += 1) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch (e) { }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`伺服器沒有啟動：${serverLog}`);
}

async function req(p, { method = 'GET', body, cookie, csrf, headers = {}, base = BASE } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (cookie) h.Cookie = cookie;
  if (csrf) h['X-CSRF-Token'] = csrf;
  const r = await fetch(`${base}${p}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { }
  return { status: r.status, json, text, headers: r.headers, location: r.headers.get('location'), setCookie: r.headers.get('set-cookie') };
}

async function login(u, base = BASE) {
  const r = await req('/api/auth/login', { method: 'POST', body: { username: u.name, password: u.pw }, base });
  if (r.status !== 200) return { r };
  const cookie = r.setCookie.split(';')[0];
  const me = await req('/api/auth/me', { cookie, base });
  return { r, cookie, csrf: me.json && me.json.csrf, me: me.json };
}

async function main() {
  const pool = await db();
  for (const u of Object.values(users)) {
    await pool.request().input('username', sql.NVarChar(50), u.name).input('password', sql.NVarChar(200), u.pw).input('iterations', sql.Int, 1000).execute('sp_AdminCreateAccount');
  }
  await pool.request().input('username', sql.NVarChar(50), users.off.name).input('is_active', sql.Bit, 0).execute('sp_AdminSetActive');

  const srv = startServer();
  const L = '登入';
  const P = '權限保護';
  const S = '安全性';
  const F = '原有功能';
  try {
    await waitUp();

    const A = await login(users.a);
    const sc = A.r.setCookie || '';
    check('A01', L, '正確姓名與密碼可以登入', A.r.status === 200 && A.r.json.ok && A.me.username === users.a.name, A.me && A.me.username);
    check('A02', S, 'Session Cookie 設定 HttpOnly 與 SameSite=Lax', /HttpOnly/i.test(sc) && /SameSite=Lax/i.test(sc), sc.replace(/=([^;]{6})[^;]*/, '=$1…'));

    const wrong = await req('/api/auth/login', { method: 'POST', body: { username: users.a.name, password: 'wrong-password-123' } });
    const ghost = await req('/api/auth/login', { method: 'POST', body: { username: `不存在的人${tag}`, password: 'wrong-password-123' } });
    check('A03', L, '錯誤密碼無法登入', wrong.status === 401 && !wrong.setCookie, wrong.json && wrong.json.error);
    check('A04', S, '帳號不存在與密碼錯誤的回應完全相同（不暴露帳號是否存在）', ghost.status === wrong.status && ghost.json.error === wrong.json.error, ghost.json && ghost.json.error);

    const blank1 = await req('/api/auth/login', { method: 'POST', body: { username: '', password: '' } });
    const blank2 = await req('/api/auth/login', { method: 'POST', body: { username: '   ', password: 'x' } });
    const blank3 = await req('/api/auth/login', { method: 'POST', body: { username: users.a.name, password: '' } });
    check('A05', L, '空白姓名或密碼無法登入', [blank1, blank2, blank3].every((x) => x.status === 400 && !x.setCookie), blank1.json && blank1.json.error);

    const home = await req('/');
    const homeHtml = await req('/index.html');
    const loginPage = await req('/login');
    check('A06', P, '未登入進入主頁 → 導向登入頁', home.status === 302 && home.location === '/login' && homeHtml.status === 302 && loginPage.status === 200 && /登入/.test(loginPage.text), `${home.status} → ${home.location}`);

    const apiList = ['/api/groups', '/api/groups/1/balances', '/api/groups/1/expenses', '/api/groups/1/settlements', '/api/groups/1/report?year=2026&month=11', '/api/groups/1/members', '/api/groups/1/suggestions', '/api/auth/me'];
    const anon = await Promise.all(apiList.map((u) => req(u).then((x) => x.status)));
    const anonPost = await req('/api/groups/1/expenses', { method: 'POST', body: { payer_id: 1, title: '偷記', amount: 100, expense_date: '2026-12-01', participants: [1, 2] } });
    const anonDel = await req('/api/expenses/1', { method: 'DELETE' });
    check('A07', P, '未登入不能直接呼叫帳務 API（讀取與寫入皆 401）', anon.every((s) => s === 401) && anonPost.status === 401 && anonDel.status === 401, `${anon.join(',')}；POST ${anonPost.status}；DELETE ${anonDel.status}`);

    const aiAnon = await Promise.all([
      req('/api/ai/status'), req('/api/ai/providers'),
      req('/api/ai/chat', { method: 'POST', body: { group_id: 1, me_id: 1, message: '我欠誰錢' } }),
      req('/api/ai/chat/stream', { method: 'POST', body: { group_id: 1, me_id: 1, message: '我欠誰錢' } }),
      req(`/api/ai/pending/${crypto.randomUUID()}/confirm`, { method: 'POST', body: { group_id: 1 } }),
    ]);
    check('A08', P, '未登入不能呼叫 AI API', aiAnon.every((x) => x.status === 401), aiAnon.map((x) => x.status).join(','));

    const reload = await req('/', { cookie: A.cookie });
    const me2 = await req('/api/auth/me', { cookie: A.cookie });
    check('A09', L, '重新整理後維持登入狀態', reload.status === 200 && /校園分帳簿/.test(reload.text) && me2.json.username === users.a.name, `GET / → ${reload.status}`);

    const B = await login(users.b);
    check('A10', L, '另一個帳號可以同時登入', B.r.status === 200 && B.me.username === users.b.name && B.cookie !== A.cookie);

    const conv = crypto.randomUUID();
    const aChat = await req('/api/ai/chat', { method: 'POST', cookie: A.cookie, csrf: A.csrf, body: { conv_id: conv, group_id: 1, me_id: 1, message: '晚餐我付了 800 元，大家平分' } });
    const op = aChat.json && aChat.json.pending && aChat.json.pending[0];
    const bSameConv = await req('/api/ai/chat', { method: 'POST', cookie: B.cookie, csrf: B.csrf, body: { conv_id: conv, group_id: 1, me_id: 2, message: '改成 600 元' } });
    const bConfirm = op ? await req(`/api/ai/pending/${op.id}/confirm`, { method: 'POST', cookie: B.cookie, csrf: B.csrf, body: { group_id: 1 } }) : { status: 0 };
    const bCancel = op ? await req(`/api/ai/pending/${op.id}/cancel`, { method: 'POST', cookie: B.cookie, csrf: B.csrf, body: { group_id: 1 } }) : { status: 0 };
    const bReset = await req('/api/ai/reset', { method: 'POST', cookie: B.cookie, csrf: B.csrf, body: { conv_id: conv } });
    const aConfirm = op ? await req(`/api/ai/pending/${op.id}/confirm`, { method: 'POST', cookie: A.cookie, csrf: A.csrf, body: { group_id: 1 } }) : { status: 0 };
    check('A11', S, '不同登入 Session 的 AI 待確認操作互相隔離：乙不能確認或取消甲的預覽，用相同對話編號也看不到甲的預覽', !!op && bConfirm.status === 404 && bCancel.status === 404 && bSameConv.json && (bSameConv.json.pending || []).length === 0 && bReset.status === 200 && aConfirm.status === 200, `甲 ${op && op.code}；乙確認 ${bConfirm.status}、取消 ${bCancel.status}、同對話修改後預覽 ${(bSameConv.json && bSameConv.json.pending || []).length} 張；甲確認 ${aConfirm.status}`);
    const meA = await req('/api/auth/me', { cookie: A.cookie });
    const meB = await req('/api/auth/me', { cookie: B.cookie });
    check('A12', L, '不同帳號的 Session 不會互相干擾', meA.json.username === users.a.name && meB.json.username === users.b.name);

    const members = (await req('/api/groups/1/members', { cookie: A.cookie })).json.data;
    const other = members.find((m) => m.user_id !== 1);
    const forOther = await req('/api/groups/1/expenses', { method: 'POST', cookie: A.cookie, csrf: A.csrf, body: { payer_id: other.user_id, title: `代記${tag}`, amount: 120, category: '餐飲', expense_date: '2026-12-20', participants: members.map((m) => m.user_id) } });
    const bals = (await req('/api/groups/1/balances', { cookie: A.cookie })).json.data;
    const debtor = bals.find((x) => x.net_balance < 0);
    const creditor = bals.find((x) => x.net_balance > 0);
    const settle = await req('/api/groups/1/settlements', { method: 'POST', cookie: A.cookie, csrf: A.csrf, body: { from_user_id: debtor.user_id, to_user_id: creditor.user_id, amount: 1 } });
    check('A13', F, '登入後仍能替其他成員新增支出與記錄還款', forOther.status === 200 && settle.status === 200, `付款人 ${other.user_name}：${forOther.status}；${debtor.user_name}→${creditor.user_name} 還款：${settle.status}`);

    const asOther = await req('/api/ai/chat', { method: 'POST', cookie: A.cookie, csrf: A.csrf, body: { conv_id: crypto.randomUUID(), group_id: 1, me_id: other.user_id, message: '我欠誰錢' } });
    const meAfter = await req('/api/auth/me', { cookie: A.cookie });
    check('A14', F, 'AI「我是」切換成其他成員仍可使用，登入操作者不變', asOther.status === 200 && meAfter.json.username === users.a.name, `我是 ${other.user_name} → 回覆 ${asOther.status}；登入者仍為 ${meAfter.json.username}`);

    const spoof = await req('/api/auth/me', { cookie: A.cookie, headers: { 'X-User': 'someone-else', 'X-Account-Id': '999' } });
    const spoofBody = await req('/api/ai/chat', { method: 'POST', cookie: A.cookie, csrf: A.csrf, body: { group_id: 1, me_id: 1, message: '你好', account_id: 999, username: users.b.name } });
    check('A15', S, '登入身分只來自後端 Session，前端傳送的帳號欄位無效', spoof.json.username === users.a.name && spoofBody.status === 200, spoof.json.username);

    const noToken = await req('/api/groups/1/expenses', { method: 'POST', cookie: A.cookie, body: { payer_id: 1, title: 'csrf', amount: 10, expense_date: '2026-12-01', participants: [1] } });
    const badToken = await req('/api/groups/1/expenses', { method: 'POST', cookie: A.cookie, csrf: 'x'.repeat(64), body: { payer_id: 1, title: 'csrf', amount: 10, expense_date: '2026-12-01', participants: [1] } });
    const otherToken = await req('/api/groups/1/expenses', { method: 'POST', cookie: A.cookie, csrf: B.csrf, body: { payer_id: 1, title: 'csrf', amount: 10, expense_date: '2026-12-01', participants: [1] } });
    const evil = await req('/api/groups/1/expenses', { method: 'POST', cookie: A.cookie, csrf: A.csrf, headers: { Origin: 'http://evil.example' }, body: { payer_id: 1, title: 'csrf', amount: 10, expense_date: '2026-12-01', participants: [1] } });
    const evilLogin = await req('/api/auth/login', { method: 'POST', headers: { Origin: 'http://evil.example' }, body: { username: users.a.name, password: users.a.pw } });
    check('A16', S, 'CSRF：缺少或錯誤的 Token、別人的 Token、其他網站來源都被拒絕（403）', [noToken, badToken, otherToken, evil, evilLogin].every((x) => x.status === 403), [noToken, badToken, otherToken, evil, evilLogin].map((x) => x.status).join(','));

    const inj = await req('/api/auth/login', { method: 'POST', body: { username: "' OR 1=1 --", password: "' OR '1'='1" } });
    const inj2 = await req('/api/auth/login', { method: 'POST', body: { username: `${users.a.name}'--`, password: 'x' } });
    const tableOk = (await pool.request().execute('sp_AdminListAccounts')).recordset.length >= 5;
    check('A17', S, 'SQL Injection 字串無法登入，也不影響資料表', inj.status === 401 && inj2.status === 401 && tableOk, `${inj.status}、${inj2.status}`);

    const xssName = `<img src=x onerror=alert(1)>${tag}`;
    const xssPw = crypto.randomBytes(10).toString('hex');
    await pool.request().input('username', sql.NVarChar(50), xssName).input('password', sql.NVarChar(200), xssPw).input('iterations', sql.Int, 1000).execute('sp_AdminCreateAccount');
    const X = await login({ name: xssName, pw: xssPw });
    const sessionJs = await req('/session.js');
    const page = await req('/', { cookie: X.cookie });
    check('A18', S, 'XSS：登入者姓名以 textContent 顯示，頁面不含使用者輸入的 HTML；CSP 禁止外部與行內腳本', X.me.username === xssName && /textContent = me\.username/.test(sessionJs.text) && !page.text.includes('onerror=alert') && /script-src 'self'/.test(page.headers.get('content-security-policy') || ''));

    const out = await req('/api/auth/logout', { method: 'POST', cookie: B.cookie, csrf: B.csrf });
    const afterOut = await Promise.all([req('/api/groups', { cookie: B.cookie }), req('/api/ai/status', { cookie: B.cookie }), req('/', { cookie: B.cookie })]);
    const reuse = await req('/api/groups/1/expenses', { method: 'POST', cookie: B.cookie, csrf: B.csrf, body: { payer_id: 1, title: 'after logout', amount: 10, expense_date: '2026-12-01', participants: [1] } });
    check('A19', L, '登出後原本的 Session 失效，不能繼續操作系統', out.status === 200 && afterOut[0].status === 401 && afterOut[1].status === 401 && afterOut[2].status === 302 && reuse.status === 401, afterOut.map((x) => x.status).join(','));

    const off = await req('/api/auth/login', { method: 'POST', body: { username: users.off.name, password: users.off.pw } });
    check('A20', L, '停用帳號無法登入（提示與密碼錯誤相同）', off.status === 401 && off.json.error === wrong.json.error, off.json.error);

    const K = await login(users.kick);
    const before = await req('/api/groups', { cookie: K.cookie });
    await pool.request().input('username', sql.NVarChar(50), users.kick.name).input('is_active', sql.Bit, 0).execute('sp_AdminSetActive');
    await new Promise((r) => setTimeout(r, 10500));
    const after = await req('/api/groups', { cookie: K.cookie });
    check('A21', L, '已登入的帳號被停用後，10 秒內 Session 失效', before.status === 200 && after.status === 401, `${before.status} → ${after.status}`);

    const A2 = await login(users.a);
    const oldA = await req('/api/groups', { cookie: A.cookie });
    const newA = await req('/api/groups', { cookie: A2.cookie });
    const fix = await req('/api/auth/login', { method: 'POST', cookie: A2.cookie, body: { username: users.a.name, password: users.a.pw } });
    const fixCookie = fix.setCookie.split(';')[0];
    const oldAfterFix = await req('/api/groups', { cookie: A2.cookie });
    check('A22', S, '登入成功後重新產生 Session ID（帶舊 Cookie 再登入，舊 ID 隨即失效）', A2.cookie !== A.cookie && oldA.status === 200 && newA.status === 200 && fixCookie !== A2.cookie && oldAfterFix.status === 401, `舊 ID 再登入後：${oldAfterFix.status}`);

    const tries = [];
    for (let i = 0; i < 5; i += 1) tries.push((await req('/api/auth/login', { method: 'POST', body: { username: users.lock.name, password: `bad-${i}-password` } })).status);
    const locked = await req('/api/auth/login', { method: 'POST', body: { username: users.lock.name, password: users.lock.pw } });
    const others = await login(users.a);
    check('A23', S, '速率限制：同一姓名連續 5 次失敗後，正確密碼也暫時無法登入（429），不影響其他帳號', tries.every((s) => s === 401) && locked.status === 429 && others.r.status === 200, `${tries.join(',')} → ${locked.status}；其他帳號 ${others.r.status}`);

    const hashes = [];
    for (const u of Object.values(users)) hashes.push((await pool.request().input('username', sql.NVarChar(50), u.name).execute('sp_GetLoginAccount')).recordset[0].password_hash);
    const plain = Object.values(users).some((u) => hashes.includes(u.pw));
    check('A24', S, '資料庫只存 PBKDF2-SHA256 加鹽雜湊，沒有明文密碼', hashes.length >= 5 && hashes.every((h) => /^pbkdf2_sha256\$\d+\$[0-9A-F]{32}\$[0-9A-F]{64}$/.test(h)) && new Set(hashes.map((h) => h.split('$')[2])).size === hashes.length && !plain, `${hashes.length} 筆，皆為 PBKDF2-SHA256，鹽值各不相同`);

    let denied = '';
    try { await pool.request().query('SELECT TOP 1 password_hash FROM Accounts'); } catch (e) { denied = e.number || e.message; }
    check('A25', S, '最小權限：網頁帳號 campus_app 不能直接讀寫 Accounts（只能透過預存程序）', [229].includes(Number(denied)) || /denied/i.test(String(denied)), `錯誤 ${denied}`);

    const meJson = JSON.stringify(meA.json);
    const leak = Object.values(users).some((u) => serverLog.includes(u.pw) || meJson.includes(u.pw)) || /password_hash|\$2[aby]\$/.test(meJson + wrong.text + serverLog) || serverLog.includes(A.cookie.split('=')[1]);
    check('A26', S, '密碼、雜湊與 Session ID 不會出現在回應或伺服器紀錄', !leak);

    const h = home.headers;
    check('A27', S, '安全標頭：CSP、X-Frame-Options、nosniff、隱藏 X-Powered-By', /default-src 'self'/.test(h.get('content-security-policy') || '') && h.get('x-frame-options') === 'DENY' && h.get('x-content-type-options') === 'nosniff' && !h.get('x-powered-by'));

    const C = others;
    const pages = await Promise.all([
      req('/api/groups', { cookie: C.cookie }), req('/api/groups/1/balances', { cookie: C.cookie }), req('/api/groups/1/expenses', { cookie: C.cookie }),
      req('/api/groups/1/settlements', { cookie: C.cookie }), req('/api/groups/1/suggestions', { cookie: C.cookie }), req('/api/groups/1/report?year=2026&month=12', { cookie: C.cookie }),
      req('/api/groups/1/members', { cookie: C.cookie }), req('/api/groups/1/check', { cookie: C.cookie }),
    ]);
    const inv = await req('/api/groups/1/invoice-expenses', {
      method: 'POST', cookie: C.cookie, csrf: C.csrf,
      body: { payer_id: 1, title: `發票${tag}`, category: '日用品', invoice: { invoice_no: `AB${String(Date.now()).slice(-8)}`, invoice_date: '2026-12-20', seller_ubn: '12345678', total: 100, items: [{ name: '衛生紙', qty: 1, price: 60, sharers: [1, 2] }, { name: '洗衣精', qty: 1, price: 40, sharers: [1] }] } },
    });
    const grp = await req('/api/groups', { method: 'POST', cookie: C.cookie, csrf: C.csrf, body: { group_name: `登入測試群組${tag}`, group_type: '社團' } });
    const gid = grp.json && grp.json.data && grp.json.data.new_group_id;
    const mem = gid ? await req(`/api/groups/${gid}/members`, { method: 'POST', cookie: C.cookie, csrf: C.csrf, body: { user_name: `成員${tag}`, student_no: `T${tag}` } }) : { status: 0 };
    const delG = gid ? await req(`/api/groups/${gid}`, { method: 'DELETE', cookie: C.cookie, csrf: C.csrf }) : { status: 0 };
    check('A28', F, '登入後六個分頁的 API（總覽、新增支出、掃發票、還款、月報表、成員）都能正常使用', pages.every((x) => x.status === 200) && inv.status === 200 && grp.status === 200 && mem.status === 200 && delG.status === 200, `讀取 ${pages.map((x) => x.status).join(',')}；發票 ${inv.status}；群組 ${grp.status}／成員 ${mem.status}／刪除 ${delG.status}`);

    const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
    if (lan) {
      const lanBase = `http://${lan.address}:${PORT}`;
      const D = await login(users.a, lanBase);
      const lanGroups = D.cookie ? await req('/api/groups', { cookie: D.cookie, base: lanBase }) : { status: 0 };
      const lanWrite = D.cookie ? await req('/api/groups/1/settlements', { method: 'POST', cookie: D.cookie, csrf: D.csrf, base: lanBase, headers: { Origin: lanBase }, body: { from_user_id: debtor.user_id, to_user_id: creditor.user_id, amount: 1 } }) : { status: 0 };
      check('A29', F, '區域網路中的其他裝置可以連線登入並操作', D.r.status === 200 && lanGroups.status === 200 && lanWrite.status === 200, `${lan.address}：登入 ${D.r.status}、讀取 ${lanGroups.status}、寫入 ${lanWrite.status}`);
    } else {
      check('A29', F, '區域網路連線（找不到區域網路 IP，略過）', true);
    }

    const ssmsUser = `管理建立${tag}`;
    const ssmsPw = `中文密碼${tag}Ab!`;
    const t0 = Date.now();
    await pool.request().input('username', sql.NVarChar(50), ssmsUser).input('password', sql.NVarChar(200), ssmsPw).execute('sp_AdminCreateAccount');
    const sqlMs = Date.now() - t0;
    const stored = (await pool.request().input('username', sql.NVarChar(50), ssmsUser).execute('sp_GetLoginAccount')).recordset[0].password_hash;
    const t1 = Date.now();
    const viaWeb = await login({ name: ssmsUser, pw: ssmsPw });
    const webMs = Date.now() - t1;
    const viaWrong = await req('/api/auth/login', { method: 'POST', body: { username: ssmsUser, password: `中文密碼${tag}ab!` } });
    check('A30', L, '用 SSMS 預存程序建立的帳號（預設 600,000 次 PBKDF2、含中文密碼）可在網頁登入；大小寫不同的密碼被拒絕', /^pbkdf2_sha256\$600000\$/.test(stored) && viaWeb.r.status === 200 && viaWeb.me.username === ssmsUser && viaWrong.status === 401, `SQL 建立 ${sqlMs} 毫秒、網頁驗證 ${webMs} 毫秒`);

    const errs = [];
    for (const [u, pw] of [[`短密碼${tag}`, '1234567'], [ssmsUser, 'another-password'], ['   ', 'long-enough-pw']]) {
      try { await pool.request().input('username', sql.NVarChar(50), u).input('password', sql.NVarChar(200), pw).input('iterations', sql.Int, 1000).execute('sp_AdminCreateAccount'); errs.push('ok'); } catch (e) { errs.push(e.number); }
    }
    check('A31', S, 'SSMS 建立帳號會檢查：密碼至少 8 字元、姓名不可重複、不可空白', errs.join(',') === '50104,50102,50101', errs.join(','));
  } finally {
    srv.kill();
    await pool.close();
  }
  const fail = results.filter((x) => !x.ok);
  console.log(`\n共 ${results.length} 項，通過 ${results.length - fail.length} 項。`);
  require('fs').writeFileSync(path.join(__dirname, 'last-auth-result.json'), JSON.stringify(results, null, 2));
  process.exit(fail.length ? 1 : 0);
}

main().catch((e) => { console.error(e); console.error(serverLog); process.exit(1); });
