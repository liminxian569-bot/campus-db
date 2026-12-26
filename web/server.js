require('dotenv').config();
const path = require('path');
const express = require('express');
const sql = require('mssql');

const config = {
  server: process.env.DB_SERVER || 'localhost',
  database: process.env.DB_NAME || 'CampusSplitDB',
  user: process.env.DB_USER || 'campus_app',
  password: process.env.DB_PASSWORD || '',
  options: {
    encrypt: true,
    trustServerCertificate: true,
  },
  pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
};

if (process.env.DB_INSTANCE) config.options.instanceName = process.env.DB_INSTANCE;
else config.port = Number(process.env.DB_PORT || 1433);

const poolPromise = sql.connect(config);

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  });
  next();
});
app.use(express.json({ limit: '1mb' }));

const auth = require('./auth')(app, poolPromise, sql);
const audit = require('./audit').createAudit(sql);
const actor = (req) => ({ accountId: req.auth && req.auth.accountId, source: 'manual' });

app.use(express.static(path.join(__dirname, 'public'), { index: false }));
app.use('/vendor', express.static(path.join(__dirname, 'node_modules', 'jsqr', 'dist')));

require('./ai/routes')(app, poolPromise, sql, auth, audit);

const route = (fn) => async (req, res) => {
  try {
    const pool = await poolPromise;
    const { data, sql: sqlText } = await fn(pool, req);
    res.json({ data, sql: sqlText });
  } catch (err) {
    const num = err.number || (err.originalError && err.originalError.info && err.originalError.info.number);

    if (num === 2812 || num === 208) {
      const file = req.path.startsWith('/api/audit') ? '13_audit_logs.sql' : '09_invoice.sql';
      return res.status(400).json({ error: `資料庫還沒有這個功能，請先在 SSMS 執行 ${file}`, code: num, sql: req.sqlText || null });
    }
    if (err.status === 401) return res.status(401).json({ error: err.message, auth: false });
    if (num >= 50000 || num === 547 || num === 2627 || err.status === 400) {
      res.status(400).json({ error: err.message, code: num || null, sql: req.sqlText || null });
    } else {
      console.error(err);
      res.status(500).json({ error: '伺服器或資料庫連線錯誤：' + err.message });
    }
  }
};

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const toInt = (v, name) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw bad(`${name} 格式錯誤`);
  return n;
};

app.get('/api/health', route(async (pool) => {
  await pool.request().query('SELECT 1 AS ok');
  return { data: { ok: true }, sql: 'SELECT 1' };
}));

app.get('/api/groups', route(async (pool) => {
  const q = `SELECT g.group_id, g.group_name, g.group_type, COUNT(gm.user_id) AS member_count
             FROM ExpenseGroups g LEFT JOIN GroupMembers gm ON gm.group_id = g.group_id
             GROUP BY g.group_id, g.group_name, g.group_type ORDER BY g.group_id`;
  const r = await pool.request().query(q);
  return { data: r.recordset, sql: 'SELECT … FROM ExpenseGroups LEFT JOIN GroupMembers GROUP BY …' };
}));

app.get('/api/groups/:id/members', route(async (pool, req) => {
  const id = toInt(req.params.id, '群組');
  const r = await pool.request().input('g', sql.Int, id).query(
    `SELECT u.user_id, u.user_name, u.student_no, gm.member_role
     FROM GroupMembers gm JOIN Users u ON u.user_id = gm.user_id
     WHERE gm.group_id = @g ORDER BY u.user_id`);
  return { data: r.recordset, sql: `SELECT … FROM GroupMembers JOIN Users WHERE group_id = ${id}` };
}));

app.get('/api/groups/:id/balances', route(async (pool, req) => {
  const id = toInt(req.params.id, '群組');
  const r = await pool.request().input('g', sql.Int, id).query(
    `SELECT user_id, user_name, total_paid, total_owed, settled_out, settled_in, net_balance
     FROM vw_MemberBalance WHERE group_id = @g ORDER BY net_balance DESC`);
  return { data: r.recordset, sql: `SELECT * FROM vw_MemberBalance WHERE group_id = ${id}` };
}));

app.get('/api/groups/:id/check', route(async (pool, req) => {
  const id = toInt(req.params.id, '群組');
  const r = await pool.request().input('g', sql.Int, id).query(
    `SELECT (SELECT ISNULL(SUM(net_balance), 0) FROM vw_MemberBalance WHERE group_id = @g) AS balance_sum,
            (SELECT COUNT(*) FROM vw_ExpenseIntegrity WHERE group_id = @g) AS problem_count`);
  return { data: r.recordset[0], sql: `SUM(net_balance) FROM vw_MemberBalance；COUNT(*) FROM vw_ExpenseIntegrity` };
}));

app.get('/api/groups/:id/expenses', route(async (pool, req) => {
  const id = toInt(req.params.id, '群組');
  const r = await pool.request().input('g', sql.Int, id).query(
    `SELECT e.expense_id, e.title, e.amount, e.category,
            CONVERT(char(10), e.expense_date, 23) AS expense_date,
            e.payer_id, p.user_name AS payer_name
     FROM Expenses e JOIN Users p ON p.user_id = e.payer_id
     WHERE e.group_id = @g
     ORDER BY e.expense_date DESC, e.expense_id DESC;

     SELECT s.expense_id, s.user_id, u.user_name, s.share_amount
     FROM ExpenseShares s
     JOIN Expenses e ON e.expense_id = s.expense_id
     JOIN Users u ON u.user_id = s.user_id
     WHERE e.group_id = @g ORDER BY s.expense_id, s.user_id;`);
  const [expenses, shares] = r.recordsets;
  const byId = new Map(expenses.map((e) => [e.expense_id, { ...e, shares: [], items: [] }]));
  shares.forEach((s) => byId.get(s.expense_id) && byId.get(s.expense_id).shares.push(s));

  try {
    const inv = await pool.request().input('g', sql.Int, id).query(
      `SELECT d.expense_id, d.invoice_no, d.line_no, d.item_name, d.quantity, d.unit_price, d.line_amount, d.sharers
       FROM vw_InvoiceItemDetail d JOIN Expenses e ON e.expense_id = d.expense_id
       WHERE e.group_id = @g ORDER BY d.expense_id, d.line_no`);
    inv.recordset.forEach((it) => {
      const e = byId.get(it.expense_id);
      if (e) { e.invoice_no = it.invoice_no; e.items.push(it); }
    });
  } catch (e) {  }
  return { data: [...byId.values()], sql: `SELECT … FROM Expenses JOIN ExpenseShares WHERE group_id = ${id}` };
}));

app.get('/api/groups/:id/settlements', route(async (pool, req) => {
  const id = toInt(req.params.id, '群組');
  const r = await pool.request().input('g', sql.Int, id).query(
    `SELECT s.settlement_id, f.user_name AS from_name, t.user_name AS to_name, s.amount,
            CONVERT(char(16), s.settled_at, 120) AS settled_at
     FROM Settlements s
     JOIN Users f ON f.user_id = s.from_user_id
     JOIN Users t ON t.user_id = s.to_user_id
     WHERE s.group_id = @g ORDER BY s.settled_at DESC, s.settlement_id DESC`);
  return { data: r.recordset, sql: `SELECT … FROM Settlements WHERE group_id = ${id}` };
}));

app.get('/api/groups/:id/suggestions', route(async (pool, req) => {
  const id = toInt(req.params.id, '群組');
  const r = await pool.request().input('group_id', sql.Int, id).execute('sp_SuggestSettlements');
  return { data: r.recordset, sql: `EXEC sp_SuggestSettlements @group_id = ${id}` };
}));

app.get('/api/groups/:id/report', route(async (pool, req) => {
  const id = toInt(req.params.id, '群組');
  const year = toInt(req.query.year, '年份');
  const month = toInt(req.query.month, '月份');
  const r = await pool.request()
    .input('group_id', sql.Int, id).input('year', sql.Int, year).input('month', sql.Int, month)
    .execute('sp_MonthlyReport');
  return {
    data: { categories: r.recordsets[0], members: r.recordsets[1] },
    sql: `EXEC sp_MonthlyReport @group_id = ${id}, @year = ${year}, @month = ${month}`,
  };
}));

app.post('/api/groups/:id/expenses', route(async (pool, req) => {
  const id = toInt(req.params.id, '群組');
  const b = req.body || {};
  const payer = toInt(b.payer_id, '付款人');
  const title = String(b.title || '').trim();
  if (!title) throw bad('請輸入支出項目');
  const amount = Number(b.amount);
  if (!(amount > 0)) throw bad('金額必須大於 0');
  const date = String(b.expense_date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw bad('日期格式錯誤');

  const base = [
    ['group_id', sql.Int, id],
    ['payer_id', sql.Int, payer],
    ['title', sql.NVarChar(100), title],
    ['amount', sql.Decimal(10, 2), amount],
    ['category', sql.NVarChar(20), String(b.category || '其他')],
    ['expense_date', sql.Date, date],
  ];

  if (b.mode === 'custom') {
    const shares = (b.shares || []).map((s) => ({ user_id: Number(s.user_id), amount: Number(s.amount) }));
    const json = JSON.stringify(shares);
    req.sqlText = `EXEC sp_AddExpenseCustomSplit ${id}, ${payer}, N'${title}', ${amount}, …, N'${json}'`;
    const out = await audit.execWrite(pool, actor(req), 'sp_AddExpenseCustomSplit', [...base, ['shares', sql.NVarChar(sql.MAX), json]]);
    return {
      data: out.recordset[0],
      sql: `EXEC sp_AddExpenseCustomSplit ${id}, ${payer}, N'${title}', ${amount}, …, N'${json}'`,
    };
  }
  const list = (b.participants || []).map(Number).join(',');
  req.sqlText = `EXEC sp_AddExpenseEqualSplit ${id}, ${payer}, N'${title}', ${amount}, …, N'${list}'`;
  const out = await audit.execWrite(pool, actor(req), 'sp_AddExpenseEqualSplit', [...base, ['participants', sql.NVarChar(400), list]]);
  return {
    data: out.recordset[0],
    sql: `EXEC sp_AddExpenseEqualSplit ${id}, ${payer}, N'${title}', ${amount}, …, N'${list}'`,
  };
}));

app.delete('/api/expenses/:id', route(async (pool, req) => {
  const id = toInt(req.params.id, '支出');
  req.sqlText = `EXEC sp_DeleteExpense @expense_id = ${id}`;
  await audit.execWrite(pool, actor(req), 'sp_DeleteExpense', [['expense_id', sql.Int, id]]);
  return { data: { deleted: id }, sql: `EXEC sp_DeleteExpense @expense_id = ${id}` };
}));

app.post('/api/groups/:id/settlements', route(async (pool, req) => {
  const id = toInt(req.params.id, '群組');
  const b = req.body || {};
  const from = toInt(b.from_user_id, '還款人');
  const to = toInt(b.to_user_id, '收款人');
  const amount = Number(b.amount);
  if (!(amount > 0)) throw bad('金額必須大於 0');
  req.sqlText = `EXEC sp_AddSettlement ${id}, ${from}, ${to}, ${amount}`;
  const out = await audit.execWrite(pool, actor(req), 'sp_AddSettlement', [
    ['group_id', sql.Int, id],
    ['from_user_id', sql.Int, from],
    ['to_user_id', sql.Int, to],
    ['amount', sql.Decimal(10, 2), amount],
  ]);
  return { data: out.recordset[0], sql: `EXEC sp_AddSettlement ${id}, ${from}, ${to}, ${amount}` };
}));

app.post('/api/groups/:id/invoice-expenses', route(async (pool, req) => {
  const id = toInt(req.params.id, '群組');
  const b = req.body || {};
  const payer = toInt(b.payer_id, '付款人');
  const inv = b.invoice || {};
  if (!/^[A-Z]{2}\d{8}$/.test(String(inv.invoice_no || ''))) throw bad('發票號碼格式錯誤');
  const json = JSON.stringify({
    invoice_no: inv.invoice_no, invoice_date: inv.invoice_date, seller_ubn: inv.seller_ubn, total: Number(inv.total),
    items: (inv.items || []).map((it) => ({ name: String(it.name).slice(0, 100), qty: Number(it.qty), price: Number(it.price), sharers: (it.sharers || []).map(Number) })),
  });
  const title = String(b.title || '').trim();
  req.sqlText = `EXEC sp_AddInvoiceExpense ${id}, ${payer}, N'${title}', N'${b.category || ''}', N'{"invoice_no":"${inv.invoice_no}", … ${inv.items ? inv.items.length : 0} 個品項}'`;
  const out = await audit.execWrite(pool, actor(req), 'sp_AddInvoiceExpense', [
    ['group_id', sql.Int, id],
    ['payer_id', sql.Int, payer],
    ['title', sql.NVarChar(100), title],
    ['category', sql.NVarChar(20), String(b.category || '其他')],
    ['invoice', sql.NVarChar(sql.MAX), json],
  ]);
  return { data: out.recordset[0], sql: req.sqlText };
}));

app.post('/api/groups', route(async (pool, req) => {
  const b = req.body || {};
  const name = String(b.group_name || '').trim();
  const type = String(b.group_type || '');
  if (!name) throw bad('請輸入群組名稱');
  req.sqlText = `EXEC sp_CreateGroup N'${name}', N'${type}'`;
  const out = await audit.execWrite(pool, actor(req), 'sp_CreateGroup', [
    ['group_name', sql.NVarChar(50), name],
    ['group_type', sql.NVarChar(10), type],
  ]);
  return { data: out.recordset[0], sql: req.sqlText };
}));

app.delete('/api/groups/:id', route(async (pool, req) => {
  const id = toInt(req.params.id, '群組');
  req.sqlText = `EXEC sp_DeleteGroup @group_id = ${id}`;
  await audit.execWrite(pool, actor(req), 'sp_DeleteGroup', [['group_id', sql.Int, id]]);
  return { data: { deleted: id }, sql: req.sqlText };
}));

app.post('/api/groups/:id/members', route(async (pool, req) => {
  const id = toInt(req.params.id, '群組');
  const b = req.body || {};
  const name = String(b.user_name || '').trim();
  const no = String(b.student_no || '').trim();
  if (!no) throw bad('請輸入學號');
  req.sqlText = `EXEC sp_AddMember ${id}, N'${name}', N'${no}'`;
  const out = await audit.execWrite(pool, actor(req), 'sp_AddMember', [
    ['group_id', sql.Int, id],
    ['user_name', sql.NVarChar(50), name],
    ['student_no', sql.NVarChar(20), no],
  ]);
  return { data: out.recordset[0], sql: req.sqlText };
}));

app.delete('/api/groups/:id/members/:uid', route(async (pool, req) => {
  const id = toInt(req.params.id, '群組');
  const uid = toInt(req.params.uid, '成員');
  req.sqlText = `EXEC sp_RemoveMember ${id}, ${uid}`;
  await audit.execWrite(pool, actor(req), 'sp_RemoveMember', [['group_id', sql.Int, id], ['user_id', sql.Int, uid]]);
  return { data: { removed: uid }, sql: req.sqlText };
}));

const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const optInt = (v, name) => (v === undefined || v === '' ? null : toInt(v, name));

app.get('/api/audit', route(async (pool, req) => {
  const q = req.query;
  const action = q.action ? String(q.action) : null;
  if (action && !audit.ACTIONS.includes(action)) throw bad('操作類型不正確');
  const source = q.source ? String(q.source) : null;
  if (source && !['manual', 'ai', 'db'].includes(source)) throw bad('操作來源不正確');
  const from = q.from ? String(q.from) : null;
  const to = q.to ? String(q.to) : null;
  if ((from && !isDate(from)) || (to && !isDate(to))) throw bad('日期格式錯誤');
  if (from && to && from > to) throw bad('開始日期不能晚於結束日期');
  const f = {
    groupId: optInt(q.group_id, '群組'),
    accountId: optInt(q.account_id, '操作者'),
    action, source, from, to,
    page: optInt(q.page, '頁碼') || 1,
    pageSize: Math.min(optInt(q.page_size, '每頁筆數') || 20, 100),
  };
  const data = await audit.list(pool, f);
  const cond = [f.groupId && `@group_id = ${f.groupId}`, f.accountId && `@account_id = ${f.accountId}`, action && `@action_type = '${action}'`,
    source && `@source = '${source}'`, from && `@date_from = '${from}'`, to && `@date_to = '${to}'`, `@page = ${f.page}`].filter(Boolean).join(', ');
  return { data, sql: `EXEC sp_GetAuditLogs ${cond}` };
}));

app.get('/api/audit/options', route(async (pool) => {
  const data = await audit.options(pool);
  return { data, sql: 'EXEC sp_GetAuditFilterOptions' };
}));

app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') return res.status(400).json({ error: '送出的資料格式錯誤' });
  console.error(err);
  res.status(500).json({ error: '伺服器發生錯誤' });
});

const PORT = Number(process.env.PORT || 3000);
poolPromise
  .then(() => {
    const server = app.listen(PORT, () => console.log(`已連上 ${config.database}，請開啟 http://localhost:${PORT}`));
    server.on('error', (err) => {
      console.error(err.code === 'EADDRINUSE' ? `連接埠 ${PORT} 已被其他程式使用，請關閉後再執行，或在 web/.env 改用其他 PORT。` : `網站無法啟動：${err.message}`);
      process.exit(1);
    });
  })
  .catch((err) => {
    console.error('無法連線到 SQL Server：', err.message);
    console.error('請檢查 web/.env 的設定，並確認 SQL Server 已開啟 TCP/IP 與 SQL 驗證（見 README）。');
    process.exit(1);
  });
