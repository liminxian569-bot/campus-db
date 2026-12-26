const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const sql = require('mssql');

const DB_NAME = process.env.TEST_DB_NAME || 'CampusSplitDB_AuditTest';
if (!/test/i.test(DB_NAME)) {
  console.error(`拒絕執行：測試資料庫名稱「${DB_NAME}」不含 Test，為了保護正式資料不執行會寫入的測試。`);
  process.exit(1);
}

const PORT = 3997;
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = crypto.randomBytes(32).toString('hex');
const FAKE_KEY = `AIzaTEST${crypto.randomBytes(12).toString('hex')}`;
const results = [];
let serverLog = '';
const tag = crypto.randomBytes(3).toString('hex');
const users = {
  a: { name: `稽核甲${tag}`, pw: crypto.randomBytes(10).toString('hex') },
  b: { name: `稽核乙${tag}`, pw: crypto.randomBytes(10).toString('hex') },
};

function check(id, area, name, ok, detail = '') {
  results.push({ id, area, name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  [${area}] ${name}${detail ? ` — ${detail}` : ''}`);
}

const connect = (user, password) => new sql.ConnectionPool({
  server: process.env.DB_SERVER || 'localhost', port: Number(process.env.DB_PORT) || 1433, database: DB_NAME,
  user, password, options: { encrypt: false, trustServerCertificate: true },
}).connect();

function startServer() {
  const env = { ...process.env, PORT: String(PORT), DB_NAME, AI_PROVIDER: 'mock', AI_MODE: '', GEMINI_API_KEY: FAKE_KEY, SESSION_SECRET: SECRET };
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

async function req(p, { method = 'GET', body, cookie, csrf, headers = {} } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (cookie) h.Cookie = cookie;
  if (csrf) h['X-CSRF-Token'] = csrf;
  const r = await fetch(`${BASE}${p}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { }
  return { status: r.status, json, text, headers: r.headers, setCookie: r.headers.get('set-cookie') };
}

async function login(u) {
  const r = await req('/api/auth/login', { method: 'POST', body: { username: u.name, password: u.pw } });
  const cookie = r.setCookie.split(';')[0];
  const me = await req('/api/auth/me', { cookie });
  return { cookie, csrf: me.json.csrf };
}

async function main() {
  const app = await connect(process.env.DB_USER, process.env.DB_PASSWORD);
  const adminPw = process.env.TEST_ADMIN_PASSWORD;
  const admin = adminPw ? await connect(process.env.TEST_ADMIN_USER || 'sa', adminPw) : null;
  for (const u of Object.values(users)) {
    await app.request().input('username', sql.NVarChar(50), u.name).input('password', sql.NVarChar(200), u.pw).input('iterations', sql.Int, 1000).execute('sp_AdminCreateAccount');
    u.id = (await app.request().input('username', sql.NVarChar(50), u.name).execute('sp_GetLoginAccount')).recordset[0].account_id;
  }

  const logs = async (filter = {}) => {
    const r = app.request();
    for (const [k, [t, v]] of Object.entries(filter)) r.input(k, t, v);
    const out = await r.input('page_size', sql.Int, 100).execute('sp_GetAuditLogs');
    return { total: out.recordsets[0][0].total, rows: out.recordsets[1] };
  };
  const count = async () => (await logs()).total;
  const rowsFor = async (type, id) => (await logs()).rows.filter((x) => x.target_type === type && x.target_id === id);
  const expenseCount = async () => (await app.request().query('SELECT COUNT(*) AS n FROM Expenses')).recordset[0].n;
  const asOperator = (accountId, call, inputs) => {
    const r = app.request().input('audit_account_id', sql.Int, accountId);
    for (const [n, t, v] of inputs) r.input(n, t, v);
    return r.query(`EXEC sys.sp_set_session_context N'audit_account_id', @audit_account_id;
BEGIN TRY ${call}; END TRY
BEGIN CATCH EXEC sys.sp_set_session_context N'audit_account_id', NULL; THROW; END CATCH;
EXEC sys.sp_set_session_context N'audit_account_id', NULL;`);
  };

  const members = (await app.request().query('SELECT u.user_id, u.user_name FROM GroupMembers gm JOIN Users u ON u.user_id = gm.user_id WHERE gm.group_id = 1 ORDER BY u.user_id')).recordset;
  const wang = members[0];
  const ids = members.map((m) => m.user_id);

  const srv = startServer();
  const R = '記錄操作者';
  const T = '交易與一致性';
  const S = '安全性';
  const Q = '查詢介面';
  const F = '原有功能';
  try {
    await waitUp();
    const A = await login(users.a);
    const B = await login(users.b);

    const before1 = await count();
    const add = await req('/api/groups/1/expenses', { method: 'POST', cookie: A.cookie, csrf: A.csrf, body: { payer_id: wang.user_id, title: `晚餐${tag}`, amount: 800, category: '餐飲', expense_date: '2026-12-26', participants: ids.slice(0, 2) } });
    const eid = add.json && add.json.data && add.json.data.new_expense_id;
    const r1 = (await rowsFor('expense', eid)).find((x) => x.action_type === 'EXPENSE_CREATE');
    const nv = r1 && JSON.parse(r1.new_value);
    check('T01', R, '手動新增支出會記錄實際登入者', add.status === 200 && r1 && r1.account_id === users.a.id && r1.operator_name === users.a.name && r1.source === 'manual' && (await count()) === before1 + 1,
      r1 && `操作者 ${r1.operator_name}、來源 ${r1.source}、${r1.summary}`);
    check('T06', R, '替其他成員記帳時，操作者與付款人分開記錄', r1 && r1.operator_name === users.a.name && r1.subject_user_id === wang.user_id && r1.subject_name === wang.user_name && nv.payer_name === wang.user_name && nv.shares.length === 2 && Number(r1.amount) === 800,
      r1 && `操作者 ${r1.operator_name}；付款人 ${r1.subject_name}；金額 ${r1.amount}；分攤 ${nv.shares.map((s) => `${s.user_name} ${s.share_amount}`).join('、')}`);

    const conv = crypto.randomUUID();
    const beforeAi = await count();
    const chat = await req('/api/ai/chat', { method: 'POST', cookie: B.cookie, csrf: B.csrf, body: { conv_id: conv, group_id: 1, me_id: wang.user_id, message: '晚餐我付了 800 元，大家平分' } });
    const op1 = chat.json && chat.json.pending && chat.json.pending[0];
    const afterPreview = await count();
    const chat2 = await req('/api/ai/chat', { method: 'POST', cookie: B.cookie, csrf: B.csrf, body: { conv_id: conv, group_id: 1, me_id: wang.user_id, message: '改成 600 元' } });
    const op2 = chat2.json && chat2.json.pending && chat2.json.pending[0];
    const afterEdit = await count();
    const conv3 = crypto.randomUUID();
    const chat3 = await req('/api/ai/chat', { method: 'POST', cookie: B.cookie, csrf: B.csrf, body: { conv_id: conv3, group_id: 1, me_id: wang.user_id, message: '午餐我付了 300 元，大家平分' } });
    const op3 = chat3.json && chat3.json.pending && chat3.json.pending[0];
    const cancel3 = op3 ? await req(`/api/ai/pending/${op3.id}/cancel`, { method: 'POST', cookie: B.cookie, csrf: B.csrf, body: { group_id: 1 } }) : { status: 0 };
    const afterCancel = await count();
    check('T03', T, 'AI 預覽、修改預覽或取消時，都不會產生稽核紀錄', !!op1 && !!op2 && op3 && cancel3.status === 200 && afterPreview === beforeAi && afterEdit === beforeAi && afterCancel === beforeAi,
      `預覽 ${op1 && op1.code} v${op1 && op1.version} → 修改 v${op2 && op2.version} → 另一筆取消；紀錄數 ${beforeAi} → ${afterPreview} → ${afterEdit} → ${afterCancel}`);

    const confirm = op2 ? await req(`/api/ai/pending/${op2.id}/confirm`, { method: 'POST', cookie: B.cookie, csrf: B.csrf, body: { group_id: 1 } }) : { status: 0 };
    const aiId = confirm.json && confirm.json.op && confirm.json.op.result && confirm.json.op.result.new_expense_id;
    const r2 = (await rowsFor('expense', aiId)).find((x) => x.action_type === 'EXPENSE_CREATE');
    check('T02', R, 'AI Agent 確認記帳後產生稽核紀錄，來源標示為 AI 並記下是哪一張預覽', confirm.status === 200 && r2 && r2.source === 'ai' && r2.account_id === users.b.id && r2.subject_name === wang.user_name && Number(r2.amount) === 600 && r2.request_ref === `AI ${op2.code} v${op2.version}`,
      r2 && `操作者 ${r2.operator_name}、來源 ${r2.source}、${r2.request_ref}、${r2.summary}`);

    const again = await req(`/api/ai/pending/${op2.id}/confirm`, { method: 'POST', cookie: B.cookie, csrf: B.csrf, body: { group_id: 1 } });
    const chat4 = await req('/api/ai/chat', { method: 'POST', cookie: B.cookie, csrf: B.csrf, body: { conv_id: crypto.randomUUID(), group_id: 1, me_id: wang.user_id, message: '宵夜我付了 240 元，大家平分' } });
    const op4 = chat4.json && chat4.json.pending && chat4.json.pending[0];
    const exBefore = await expenseCount();
    const auBefore = await count();
    const maxBefore = (await logs()).rows.reduce((m, x) => Math.max(m, Number(x.audit_id)), 0);
    const burst = op4 ? await Promise.all([1, 2, 3].map(() => req(`/api/ai/pending/${op4.id}/confirm`, { method: 'POST', cookie: B.cookie, csrf: B.csrf, body: { group_id: 1 } }))) : [];
    const exAfter = await expenseCount();
    const auAfter = await count();
    const refRows = (await logs()).rows.filter((x) => op4 && Number(x.audit_id) > maxBefore && x.request_ref === `AI ${op4.code} v${op4.version}`);
    check('T08', T, '重複確認 AI 預覽不會重複寫入帳務或稽核紀錄', again.status === 200 && again.json.already === true && (await rowsFor('expense', aiId)).length === 1 && burst.filter((x) => x.status === 200).length >= 1 && exAfter === exBefore + 1 && auAfter === auBefore + 1 && refRows.length === 1,
      `同一張再按一次：${again.status}（already）；同時按三次：${burst.map((x) => x.status).join(',')}，支出 +${exAfter - exBefore}、稽核 +${auAfter - auBefore}`);

    await asOperator(users.a.id, 'EXEC dbo.sp_TestOnly_UpdateExpense @expense_id, @title, @category', [['expense_id', sql.Int, eid], ['title', sql.NVarChar(100), `晚餐聚會${tag}`], ['category', sql.NVarChar(20), '其他']]);
    const upd = (await rowsFor('expense', eid)).find((x) => x.action_type === 'EXPENSE_UPDATE');
    const ov = upd && JSON.parse(upd.old_value), nv2 = upd && JSON.parse(upd.new_value);
    check('T05', R, '修改支出時記錄修改前與修改後的內容', upd && ov.title === `晚餐${tag}` && nv2.title === `晚餐聚會${tag}` && ov.category === '餐飲' && nv2.category === '其他' && upd.operator_name === users.a.name,
      upd && `${upd.summary}（目前網頁沒有修改支出的功能，以測試資料庫專用的預存程序模擬，觸發程序一樣會記錄）`);

    const del = await req(`/api/expenses/${eid}`, { method: 'DELETE', cookie: B.cookie, csrf: B.csrf });
    const hist = await rowsFor('expense', eid);
    const drow = hist.find((x) => x.action_type === 'EXPENSE_DELETE');
    const dov = drow && JSON.parse(drow.old_value);
    const gone = (await app.request().input('id', sql.Int, eid).query('SELECT COUNT(*) AS n FROM Expenses WHERE expense_id = @id')).recordset[0].n === 0;
    check('T04', R, '刪除支出後，原本的新增、修改紀錄仍保留，並記下刪除前的完整資料', del.status === 200 && gone && hist.length === 3 && drow.operator_name === users.b.name && dov.title === `晚餐聚會${tag}` && dov.shares.length === 2 && Number(drow.amount) === 800,
      `支出已刪除；這筆支出的紀錄 ${hist.map((x) => x.action_type).join(' → ')}；刪除前分攤 ${dov && dov.shares.length} 人`);

    const exB = await expenseCount();
    const auB = await count();
    const bad1 = await req('/api/groups/1/expenses', { method: 'POST', cookie: A.cookie, csrf: A.csrf, body: { payer_id: wang.user_id, title: '加總錯誤', amount: 1000, category: '其他', expense_date: '2026-12-26', mode: 'custom', shares: [{ user_id: ids[0], amount: 400 }, { user_id: ids[1], amount: 500 }] } });
    const bad2 = await req('/api/groups/1/expenses', { method: 'POST', cookie: A.cookie, csrf: A.csrf, body: { payer_id: wang.user_id, title: '非成員', amount: 100, category: '其他', expense_date: '2026-12-26', participants: [ids[0], 99999] } });
    let failNo = null;
    try {
      await asOperator(users.a.id, 'EXEC dbo.sp_TestOnly_FailAfterWrite @group_id, @payer_id, @participants', [['group_id', sql.Int, 1], ['payer_id', sql.Int, wang.user_id], ['participants', sql.NVarChar(400), ids.slice(0, 3).join(',')]]);
    } catch (e) { failNo = e.number; }
    check('T07', T, '交易失敗時，帳務與稽核紀錄一起回滾', bad1.status === 400 && bad2.status === 400 && failNo === 50999 && (await expenseCount()) === exB && (await count()) === auB,
      `加總錯誤 ${bad1.json && bad1.json.code}、非成員 ${bad2.json && bad2.json.code}、寫入後才失敗 ${failNo}；支出 ${exB} → ${await expenseCount()}，稽核 ${auB} → ${await count()}`);

    const anon = await Promise.all(['/api/audit', '/api/audit/options', '/api/audit?group_id=1'].map((u) => req(u)));
    check('T09', S, '未登入不能存取稽核 API', anon.every((x) => x.status === 401), anon.map((x) => x.status).join(','));

    const attempts = {
      select: "SELECT TOP 1 * FROM AuditLogs",
      insert: "INSERT INTO AuditLogs (source, action_type, target_type, target_id, summary, new_value) VALUES ('db', 'GROUP_CREATE', 'group', 1, N'偽造', N'{}')",
      update: "UPDATE AuditLogs SET summary = N'竄改'",
      delete: 'DELETE FROM AuditLogs',
      truncate: 'TRUNCATE TABLE AuditLogs',
      disable: 'DISABLE TRIGGER trg_Expenses_Audit ON Expenses',
      bypass: "INSERT INTO Expenses (group_id, payer_id, title, amount, expense_date) VALUES (1, 1, N'繞過', 1, '2026-12-26')",
    };
    const denied = {};
    for (const [k, q] of Object.entries(attempts)) {
      denied[k] = await app.request().query(q).then(() => 'ok', (e) => e.number);
    }
    let adminNote = '未提供管理者連線，略過管理者測試';
    let adminOk = true;
    if (admin) {
      const t = {};
      t.update = await admin.request().query('UPDATE AuditLogs SET summary = N\'竄改\' WHERE audit_id = (SELECT MIN(audit_id) FROM AuditLogs)').then(() => 'ok', (e) => e.number);
      t.delete = await admin.request().query('DELETE FROM AuditLogs WHERE audit_id = (SELECT MIN(audit_id) FROM AuditLogs)').then(() => 'ok', (e) => e.number);
      t.insert = await admin.request().query("INSERT INTO AuditLogs (source, action_type, target_type, target_id, summary, new_value) VALUES ('db', 'GROUP_CREATE', 'group', 1, N'偽造', N'{}')").then(() => 'ok', (e) => e.number);
      adminOk = t.update === 50303 && t.delete === 50301 && t.insert === 50302;
      adminNote = `管理者 sa 也不能修改 ${t.update}、刪除 ${t.delete}、手動新增 ${t.insert}`;
    }
    const allDenied = Object.values(denied).every((n) => n === 229 || n === 1088 || n === 3704 || n === 4902);
    const spoof = async (ctx, title) => {
      const out = await app.request().input('g', sql.Int, 1).input('p', sql.Int, wang.user_id).input('l', sql.NVarChar(400), String(ids[0])).input('t', sql.NVarChar(100), title)
        .query(`${ctx} EXEC dbo.sp_AddExpenseEqualSplit @g, @p, @t, 50, N'其他', '2026-12-26', @l; EXEC sys.sp_set_session_context N'audit_account_id', NULL;`);
      const id = out.recordset[0].new_expense_id;
      const row = (await rowsFor('expense', id))[0];
      await audit_cleanup(id);
      return row;
    };
    const audit_cleanup = (id) => asOperator(users.a.id, 'EXEC dbo.sp_DeleteExpense @expense_id', [['expense_id', sql.Int, id]]);
    const sNone = await spoof("EXEC sys.sp_set_session_context N'audit_account_id', NULL;", `沒有身分${tag}`);
    const sFake = await spoof("EXEC sys.sp_set_session_context N'audit_account_id', 987654;", `不存在的帳號${tag}`);
    const spoofOk = [sNone, sFake].every((x) => x && x.account_id === null && x.source === 'db' && x.db_login === 'campus_app' && x.operator_name === null);
    check('T10', S, '網頁資料庫帳號 campus_app 不能直接讀取、新增、修改、刪除稽核紀錄，也不能關閉觸發程序或繞過預存程序；沒有登入者或冒用不存在的帳號時，不會算到任何帳號頭上', allDenied && adminOk && spoofOk,
      `${Object.entries(denied).map(([k, n]) => `${k} ${n}`).join('、')}；${adminNote}；沒有登入者、不存在的帳號 987654 → 記為資料庫直接操作（${sNone && sNone.db_login}），操作者空白`);

    const settle = await req('/api/groups/1/settlements', { method: 'POST', cookie: A.cookie, csrf: A.csrf, body: await (async () => {
      const bal = (await app.request().query('SELECT user_id, net_balance FROM vw_MemberBalance WHERE group_id = 1 ORDER BY net_balance')).recordset;
      return { from_user_id: bal[0].user_id, to_user_id: bal[bal.length - 1].user_id, amount: 1 };
    })() });
    const all = await req('/api/audit?page_size=100', { cookie: A.cookie });
    const list = all.json && all.json.data;
    const byA = await req(`/api/audit?account_id=${users.a.id}&page_size=100`, { cookie: A.cookie });
    const byAct = await req('/api/audit?action=EXPENSE_DELETE&page_size=100', { cookie: A.cookie });
    const bySrc = await req('/api/audit?source=ai&page_size=100', { cookie: A.cookie });
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const byDay = await req(`/api/audit?from=${today}&to=${today}&page_size=100`, { cookie: A.cookie });
    const byFuture = await req('/api/audit?from=2099-01-01', { cookie: A.cookie });
    const byGroup = await req('/api/audit?group_id=1&page_size=100', { cookie: A.cookie });
    const p1 = await req('/api/audit?page=1&page_size=2', { cookie: A.cookie });
    const p2 = await req('/api/audit?page=2&page_size=2', { cookie: A.cookie });
    const opts = await req('/api/audit/options', { cookie: A.cookie });
    const sorted = list.rows.every((r, i, a) => i === 0 || a[i - 1].created_at >= r.created_at);
    const badQ = await Promise.all(['/api/audit?action=DROP', '/api/audit?from=2026-13-40', '/api/audit?page=-1', '/api/audit?source=x', '/api/audit?from=2026-12-31&to=2026-12-01'].map((u) => req(u, { cookie: A.cookie })));
    check('T11', Q, '稽核查詢可依操作者、類型、來源、日期、群組篩選，由新到舊排列並分頁',
      settle.status === 200 && sorted && byA.json.data.rows.every((r) => r.account_id === users.a.id) && byA.json.data.total >= 2
      && byAct.json.data.rows.length >= 1 && byAct.json.data.rows.every((r) => r.action_type === 'EXPENSE_DELETE')
      && bySrc.json.data.rows.every((r) => r.source === 'ai') && bySrc.json.data.total >= 2
      && byDay.json.data.total === list.total && byFuture.json.data.total === 0 && byGroup.json.data.rows.every((r) => r.group_id === 1)
      && p1.json.data.rows.length === 2 && p2.json.data.rows.length === 2 && p1.json.data.rows[0].audit_id !== p2.json.data.rows[0].audit_id && p1.json.data.total === list.total
      && opts.status === 200 && opts.json.data.operators.some((o) => o.account_id === users.a.id) && badQ.every((x) => x.status === 400),
      `全部 ${list.total} 筆；甲 ${byA.json.data.total}、刪除支出 ${byAct.json.data.total}、AI ${bySrc.json.data.total}、今天 ${byDay.json.data.total}、未來 ${byFuture.json.data.total}；錯誤參數 ${badQ.map((x) => x.status).join(',')}`);

    const evil = `<img src=x onerror=alert(1)>'; DROP TABLE AuditLogs;--${tag}`;
    const xss = await req('/api/groups/1/expenses', { method: 'POST', cookie: A.cookie, csrf: A.csrf, body: { payer_id: wang.user_id, title: evil, amount: 10, category: '其他', expense_date: '2026-12-26', participants: [ids[0]] } });
    const xid = xss.json && xss.json.data && xss.json.data.new_expense_id;
    const xrow = (await rowsFor('expense', xid))[0];
    const sqli = await req('/api/audit?group_id=1%20OR%201%3D1', { cookie: A.cookie });
    const sqli2 = await req("/api/audit?action=EXPENSE_CREATE'%20OR%20'1'='1", { cookie: A.cookie });
    const noCsrf = await req('/api/groups/1/expenses', { method: 'POST', cookie: A.cookie, body: { payer_id: wang.user_id, title: '沒有 CSRF', amount: 10, category: '其他', expense_date: '2026-12-26', participants: [ids[0]] } });
    const evilOrigin = await req('/api/groups/1/settlements', { method: 'POST', cookie: A.cookie, csrf: A.csrf, headers: { Origin: 'https://evil.example' }, body: { from_user_id: ids[0], to_user_id: ids[1], amount: 1 } });
    const tableAlive = (await logs()).total > 0;
    const frontend = fs.readFileSync(path.join(__dirname, '..', 'public', 'audit-log.js'), 'utf8');
    const usesEsc = /\$\{esc\(text\)\}/.test(frontend) && /r\.summary\.slice/.test(frontend) && /\$\{esc\(r\.operator_name/.test(frontend) && /\$\{esc\(label\)\}/.test(frontend);
    const csp = (await req('/', { cookie: A.cookie })).headers.get('content-security-policy') || '';
    check('T12', S, 'SQL Injection、XSS、CSRF 防護正常', xss.status === 200 && xrow && xrow.summary.includes(evil) && tableAlive && sqli.status === 400 && sqli2.status === 400
      && noCsrf.status === 403 && evilOrigin.status === 403 && usesEsc && /script-src 'self'/.test(csp),
      `惡意標題原樣存成文字、AuditLogs 仍在；注入篩選 ${sqli.status}/${sqli2.status}；沒有 CSRF ${noCsrf.status}、外站 Origin ${evilOrigin.status}；畫面以 esc() 輸出並有 CSP`);

    const dump = JSON.stringify((await logs()).rows) + JSON.stringify((await req('/api/audit?page_size=100', { cookie: A.cookie })).json);
    const secrets = [users.a.pw, users.b.pw, SECRET, FAKE_KEY, A.cookie.split('=')[1], B.cookie.split('=')[1], decodeURIComponent(A.cookie.split('=')[1]), process.env.DB_PASSWORD];
    const leaked = secrets.filter((s) => s && dump.includes(s));
    const words = ['password', 'pbkdf2_sha256', '$2a$', '$2b$', 'csrf', 'api_key', 'session'].filter((w) => dump.toLowerCase().includes(w.toLowerCase()));
    const cols = admin ? (await admin.request().query("SELECT name FROM sys.columns WHERE object_id = OBJECT_ID('AuditLogs')")).recordset.map((c) => c.name) : Object.keys((await logs()).rows[0] || {});
    check('T13', S, '稽核紀錄不包含密碼、密碼雜湊、API Key、Session 或 CSRF Token', leaked.length === 0 && words.length === 0 && cols.length > 0 && !cols.some((c) => /pass|hash|token|key|secret/i.test(c)),
      `檢查 ${secrets.length} 個機密值與 ${7} 個關鍵字：外洩 ${leaked.length} 個、出現 ${words.length} 個；AuditLogs ${cols.length} 個欄位都不是敏感欄位`);

    const grp = await req('/api/groups', { method: 'POST', cookie: A.cookie, csrf: A.csrf, body: { group_name: `稽核群組${tag}`, group_type: '社團' } });
    const gid = grp.json && grp.json.data && grp.json.data.new_group_id;
    const mem = await req(`/api/groups/${gid}/members`, { method: 'POST', cookie: B.cookie, csrf: B.csrf, body: { user_name: wang.user_name, student_no: (await app.request().input('u', sql.Int, wang.user_id).query('SELECT student_no FROM Users WHERE user_id = @u')).recordset[0].student_no } });
    const rem = await req(`/api/groups/${gid}/members/${wang.user_id}`, { method: 'DELETE', cookie: A.cookie, csrf: A.csrf });
    const mem2 = await req(`/api/groups/${gid}/members`, { method: 'POST', cookie: A.cookie, csrf: A.csrf, body: { user_name: wang.user_name, student_no: (await app.request().input('u', sql.Int, wang.user_id).query('SELECT student_no FROM Users WHERE user_id = @u')).recordset[0].student_no } });
    const dg = await req(`/api/groups/${gid}`, { method: 'DELETE', cookie: B.cookie, csrf: B.csrf });
    const inv = await req('/api/groups/1/invoice-expenses', { method: 'POST', cookie: A.cookie, csrf: A.csrf, body: { payer_id: wang.user_id, title: `發票${tag}`, category: '日用品', invoice: { invoice_no: `AU${String(Date.now()).slice(-8)}`, invoice_date: '2026-12-20', seller_ubn: '12345678', total: 100, items: [{ name: '衛生紙', qty: 1, price: 60, sharers: ids.slice(0, 2) }, { name: '洗衣精', qty: 1, price: 40, sharers: [ids[0]] }] } } });
    const iid = inv.json && inv.json.data && inv.json.data.new_expense_id;
    const irow = (await rowsFor('expense', iid))[0];
    const inew = irow && JSON.parse(irow.new_value);
    const gRows = (await logs({ group_id: [sql.Int, gid] })).rows.map((x) => x.action_type).reverse();
    const optAfter = await req('/api/audit/options', { cookie: A.cookie });
    const delGroupListed = optAfter.json.data.groups.find((g) => g.group_id === gid);
    const reads = await Promise.all(['/api/groups', '/api/groups/1/balances', '/api/groups/1/expenses', '/api/groups/1/settlements', '/api/groups/1/suggestions', '/api/groups/1/report?year=2026&month=12', '/api/groups/1/members', '/api/groups/1/check'].map((u) => req(u, { cookie: A.cookie })));
    const chk = (await req('/api/groups/1/check', { cookie: A.cookie })).json.data;
    check('T14', F, '原有功能正常，群組、成員、發票、還款的操作都有對應紀錄，刪除的群組紀錄仍可查',
      [grp, mem, rem, mem2, dg, inv, settle].every((x) => x.status === 200) && reads.every((x) => x.status === 200)
      && gRows.join(',') === 'GROUP_CREATE,MEMBER_ADD,MEMBER_REMOVE,MEMBER_ADD,MEMBER_REMOVE,GROUP_DELETE'
      && irow.action_type === 'INVOICE_EXPENSE_CREATE' && inew.invoice.items.length === 2 && inew.shares.length === 2
      && delGroupListed && delGroupListed.deleted === 1 && Number(chk.balance_sum) === 0 && chk.problem_count === 0,
      `群組紀錄 ${gRows.join(' → ')}；發票 ${irow && irow.summary}；讀取 ${reads.map((x) => x.status).join(',')}；帳目加總 ${chk.balance_sum}`);
  } finally {
    srv.kill();
    await app.close();
    if (admin) await admin.close();
  }
  const fail = results.filter((x) => !x.ok);
  results.sort((a, b) => a.id.localeCompare(b.id));
  console.log(`\n共 ${results.length} 項，通過 ${results.length - fail.length} 項。`);
  fs.writeFileSync(path.join(__dirname, 'last-audit-result.json'), JSON.stringify(results, null, 2));
  process.exit(fail.length ? 1 : 0);
}

main().catch((e) => { console.error(e); console.error(serverLog); process.exit(1); });
