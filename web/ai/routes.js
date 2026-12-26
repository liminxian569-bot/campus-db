const createDb = require('./db');
const createPendingStore = require('./pending');
const { createExecutor } = require('./tools');
const { createAgent } = require('./agent');

module.exports = function mountAi(app, poolPromise, sql, auth, audit) {
  const db = createDb(poolPromise, sql, audit);
  const pending = createPendingStore();
  const execute = createExecutor({ db, pending });
  const agent = createAgent({ db, pending, execute });

  const int = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
  const uuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  const providerOk = (v) => v === undefined || v === null || v === '' || ['gemini', 'anthropic', 'claude', 'ollama', 'mock'].includes(String(v).toLowerCase());
  const checked = new Map();
  const key = (req, convId) => `${auth.aiOwner(req)}:${convId}`;
  const owned = (req, op) => op && typeof op.conv_id === 'string' && op.conv_id.startsWith(`${auth.aiOwner(req)}:`);

  app.get('/api/ai/status', (req, res) => res.json(agent.status()));
  app.get('/api/ai/providers', (req, res) => res.json(agent.list()));

  app.post('/api/ai/providers/:id/check', async (req, res) => {
    const id = String(req.params.id).toLowerCase();
    if (!['gemini', 'anthropic', 'ollama', 'mock'].includes(id)) return res.status(400).json({ error: '不支援這個模型供應商' });
    const prev = checked.get(id);
    if (prev && Date.now() - prev.at < 10000) return res.json(prev.result);
    const result = await agent.check(id);
    checked.set(id, { at: Date.now(), result });
    res.json(result);
  });

  function parse(req) {
    const b = req.body || {};
    const groupId = int(b.group_id);
    const message = String(b.message || '').trim();
    if (!groupId) return { error: '請先選擇群組' };
    if (!message) return { error: '請輸入訊息' };
    if (message.length > 1000) return { error: '訊息太長，請縮短到 1000 字以內' };
    if (!providerOk(b.provider)) return { error: '不支援這個模型供應商' };
    const convId = uuid(b.conv_id) ? b.conv_id : agent.newId();
    return {
      convId,
      convKey: key(req, convId),
      operator: req.auth,
      groupId,
      meId: int(b.me_id),
      message,
      provider: b.provider ? String(b.provider) : null,
      requestId: uuid(b.request_id) ? b.request_id : null,
    };
  }

  app.post('/api/ai/chat', async (req, res) => {
    const a = parse(req);
    if (a.error) return res.status(400).json({ error: a.error });
    const ctrl = new AbortController();
    res.on('close', () => { if (!res.writableFinished) ctrl.abort(); });
    try {
      const r = await agent.chat({ ...a, convId: a.convKey, signal: ctrl.signal });
      if (!res.writable) return;
      res.status(r.error ? r.code || 500 : 200).json({ conv_id: a.convId, ...r });
    } catch (err) {
      if (res.writable) res.status(err.status || 500).json({ conv_id: a.convId, error: err.status ? err.message : `伺服器或資料庫錯誤：${err.message}`, retryable: !err.status });
    }
  });

  app.post('/api/ai/chat/stream', async (req, res) => {
    const a = parse(req);
    if (a.error) return res.status(400).json({ error: a.error });
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const send = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    const ctrl = new AbortController();
    res.on('close', () => { if (!res.writableFinished) ctrl.abort(); });
    send('start', { conv_id: a.convId });
    try {
      const r = await agent.chat({ ...a, convId: a.convKey, signal: ctrl.signal, emit: send });
      send(r.error ? 'error' : 'final', { conv_id: a.convId, ...r });
    } catch (err) {
      send('error', { conv_id: a.convId, error: err.status ? err.message : `伺服器或資料庫錯誤：${err.message}`, retryable: !err.status });
    }
    res.end();
  });

  app.post('/api/ai/cancel', (req, res) => {
    const b = req.body || {};
    res.json({ cancelled: uuid(b.conv_id) ? agent.cancel(key(req, b.conv_id), uuid(b.request_id) ? b.request_id : null) : false });
  });

  app.post('/api/ai/reset', (req, res) => {
    const b = req.body || {};
    if (uuid(b.conv_id)) agent.reset(key(req, b.conv_id));
    res.json({ conv_id: agent.newId() });
  });

  const runners = {
    equal_expense: (op, actor) => db.addEqual(op.group_id, op.params, actor),
    custom_expense: (op, actor) => db.addCustom(op.group_id, op.params, actor),
    settlement: (op, actor) => db.addSettlement(op.group_id, op.params, actor),
  };
  const aiActor = (req, op) => ({ accountId: req.auth && req.auth.accountId, source: 'ai', ref: `AI ${op.code} v${op.version}` });

  app.post('/api/ai/pending/:id/confirm', async (req, res) => {
    const groupId = int((req.body || {}).group_id);
    if (!groupId) return res.status(400).json({ error: '請先選擇群組' });
    if (!uuid(req.params.id) || !owned(req, pending.get(req.params.id))) return res.status(404).json({ error: '找不到這筆待確認操作' });
    const r = await pending.confirm(req.params.id, groupId, (op) => runners[op.type](op, aiActor(req, op)));
    const op = pending.get(req.params.id);
    if (r.code === 200 && op && !r.already) {
      const id = op.type === 'settlement' ? r.op.result.new_settlement_id : r.op.result.new_expense_id;
      agent.note(op.conv_id, `使用者已按確認，${op.code} ${op.preview.kind}已成功寫入資料庫（編號 ${id}）`);
    }
    if (r.code === 400 && op) agent.note(op.conv_id, `使用者按了確認，但資料庫拒絕 ${op.code} ${op.preview.kind}：${r.error}`);
    res.status(r.code).json(r.code === 200 ? { op: r.op, sql: r.sql || null, already: !!r.already } : { error: r.error, sql: r.sql || null, op: r.op || null });
  });

  app.post('/api/ai/pending/:id/cancel', (req, res) => {
    const groupId = int((req.body || {}).group_id);
    if (!uuid(req.params.id) || !owned(req, pending.get(req.params.id))) return res.status(404).json({ error: '找不到這筆待確認操作' });
    const r = pending.cancel(req.params.id, groupId);
    const op = pending.get(req.params.id);
    if (r.code === 200 && op) agent.note(op.conv_id, `使用者取消了 ${op.code} ${op.preview.kind}，沒有寫入資料庫`);
    res.status(r.code).json(r.code === 200 ? { op: r.op } : { error: r.error });
  });
};
