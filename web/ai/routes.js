const createDb = require('./db');
const createPendingStore = require('./pending');
const { createExecutor } = require('./tools');
const { createAgent } = require('./agent');

module.exports = function mountAi(app, poolPromise, sql) {
  const db = createDb(poolPromise, sql);
  const pending = createPendingStore();
  const execute = createExecutor({ db, pending });
  const agent = createAgent({ db, pending, execute });

  const int = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
  const convOk = (v) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);

  app.get('/api/ai/status', (req, res) => res.json(agent.status()));

  app.post('/api/ai/chat', async (req, res) => {
    const b = req.body || {};
    const groupId = int(b.group_id);
    const message = String(b.message || '').trim();
    if (!groupId) return res.status(400).json({ error: '請先選擇群組' });
    if (!message) return res.status(400).json({ error: '請輸入訊息' });
    if (message.length > 1000) return res.status(400).json({ error: '訊息太長，請縮短到 1000 字以內' });
    const convId = convOk(b.conv_id) ? b.conv_id : agent.newId();
    try {
      const r = await agent.chat({ convId, groupId, meId: int(b.me_id), message });
      res.status(r.error ? r.code || 500 : 200).json({ conv_id: convId, ...r });
    } catch (err) {
      res.status(err.status || 500).json({ conv_id: convId, error: err.status ? err.message : `伺服器或資料庫錯誤：${err.message}` });
    }
  });

  app.post('/api/ai/reset', (req, res) => {
    const b = req.body || {};
    if (convOk(b.conv_id)) agent.reset(b.conv_id);
    res.json({ conv_id: agent.newId() });
  });

  const runners = {
    equal_expense: (op) => db.addEqual(op.group_id, op.params),
    custom_expense: (op) => db.addCustom(op.group_id, op.params),
    settlement: (op) => db.addSettlement(op.group_id, op.params),
  };

  app.post('/api/ai/pending/:id/confirm', async (req, res) => {
    const groupId = int((req.body || {}).group_id);
    if (!groupId) return res.status(400).json({ error: '請先選擇群組' });
    const r = await pending.confirm(req.params.id, groupId, (op) => runners[op.type](op));
    const op = pending.get(req.params.id);
    if (r.code === 200 && op && !r.already) {
      const id = op.type === 'settlement' ? r.op.result.new_settlement_id : r.op.result.new_expense_id;
      agent.note(op.conv_id, `使用者已按確認，${op.preview.kind}已成功寫入資料庫（編號 ${id}）`);
    }
    if (r.code === 400 && op) agent.note(op.conv_id, `使用者按了確認，但資料庫拒絕這筆${op.preview.kind}：${r.error}`);
    res.status(r.code).json(r.code === 200 ? { op: r.op, sql: r.sql || null, already: !!r.already } : { error: r.error, sql: r.sql || null, op: r.op || null });
  });

  app.post('/api/ai/pending/:id/cancel', (req, res) => {
    const groupId = int((req.body || {}).group_id);
    const r = pending.cancel(req.params.id, groupId);
    const op = pending.get(req.params.id);
    if (r.code === 200 && op) agent.note(op.conv_id, `使用者取消了這筆${op.preview.kind}，沒有寫入資料庫`);
    res.status(r.code).json(r.code === 200 ? { op: r.op } : { error: r.error });
  });
};
