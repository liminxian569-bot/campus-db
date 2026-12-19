const crypto = require('crypto');

const TTL_MS = 10 * 60 * 1000;

module.exports = function createPendingStore() {
  const ops = new Map();

  function sweep() {
    const now = Date.now();
    for (const [id, op] of ops) if (now - op.created > 60 * 60 * 1000) ops.delete(id);
  }

  function create(ctx, type, params, preview) {
    sweep();
    const op = {
      id: crypto.randomUUID(),
      group_id: ctx.groupId,
      conv_id: ctx.convId,
      type,
      params,
      preview,
      created: Date.now(),
      expires_at: Date.now() + TTL_MS,
      status: 'pending',
      result: null,
    };
    ops.set(op.id, op);
    return op;
  }

  const view = (op) => ({
    id: op.id, group_id: op.group_id, type: op.type, preview: op.preview,
    expires_at: op.expires_at, status: op.status, result: op.result,
  });

  async function confirm(id, groupId, execute) {
    const op = ops.get(id);
    if (!op) return { code: 404, error: '找不到這筆待確認操作，可能已過期或伺服器重新啟動過' };
    if (op.group_id !== groupId) return { code: 409, error: '這筆操作屬於其他群組，不能在目前的群組執行' };
    if (op.status === 'done') return { code: 200, op: view(op), already: true };
    if (op.status === 'executing') return { code: 409, error: '這筆操作正在寫入中，請勿重複確認' };
    if (op.status !== 'pending') return { code: 409, error: op.status === 'cancelled' ? '這筆操作已取消' : '這筆操作已失敗，請重新建立' };
    if (Date.now() > op.expires_at) { op.status = 'expired'; return { code: 410, error: '這筆操作已超過 10 分鐘有效期限，請重新建立' }; }
    op.status = 'executing';
    try {
      const r = await execute(op);
      op.status = 'done';
      op.result = r.data;
      return { code: 200, op: view(op), sql: r.sql };
    } catch (err) {
      op.status = 'failed';
      op.error = err.message;
      return { code: 400, error: err.message, sql: err.sqlText || null, op: view(op) };
    }
  }

  function cancel(id, groupId) {
    const op = ops.get(id);
    if (!op) return { code: 404, error: '找不到這筆待確認操作' };
    if (op.group_id !== groupId) return { code: 409, error: '這筆操作屬於其他群組' };
    if (op.status !== 'pending') return { code: 409, error: '這筆操作已經不能取消' };
    op.status = 'cancelled';
    return { code: 200, op: view(op) };
  }

  function invalidateConversation(convId) {
    for (const op of ops.values()) if (op.conv_id === convId && op.status === 'pending') op.status = 'cancelled';
  }

  return { create, confirm, cancel, view, invalidateConversation, get: (id) => ops.get(id) };
};
