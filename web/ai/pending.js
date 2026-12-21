const crypto = require('crypto');

const TTL_MS = 10 * 60 * 1000;

const STATUS_TEXT = {
  cancelled: '這張預覽已取消',
  superseded: '這張預覽已被修改後的新預覽取代，請確認新的那一張',
  failed: '這張預覽寫入失敗，請重新建立',
  expired: '這張預覽已超過 10 分鐘有效期限，請重新建立',
};

module.exports = function createPendingStore() {
  const ops = new Map();
  const counters = new Map();

  function sweep() {
    const now = Date.now();
    for (const [id, op] of ops) if (now - op.created > 60 * 60 * 1000) ops.delete(id);
  }

  function refresh(op) {
    if (op.status === 'pending' && Date.now() > op.expires_at) op.status = 'expired';
    return op;
  }

  function create(ctx, type, params, preview, replaces = null) {
    sweep();
    let code;
    let version = 1;
    if (replaces) {
      code = replaces.code;
      version = replaces.version + 1;
    } else {
      const n = (counters.get(ctx.convId) || 0) + 1;
      counters.set(ctx.convId, n);
      code = `P${n}`;
    }
    const op = {
      id: crypto.randomUUID(),
      code,
      version,
      group_id: ctx.groupId,
      conv_id: ctx.convId,
      turn_id: ctx.turnId || null,
      type,
      params,
      preview,
      created: Date.now(),
      expires_at: Date.now() + TTL_MS,
      status: 'pending',
      result: null,
      replaced_by: null,
    };
    ops.set(op.id, op);
    if (replaces) {
      replaces.status = 'superseded';
      replaces.replaced_by = op.id;
    }
    return op;
  }

  const view = (op) => ({
    id: op.id, code: op.code, version: op.version, group_id: op.group_id, type: op.type, preview: op.preview,
    expires_at: op.expires_at, status: refresh(op).status, result: op.result, replaced_by: op.replaced_by,
  });

  async function confirm(id, groupId, execute) {
    const op = ops.get(id);
    if (!op) return { code: 404, error: '找不到這筆待確認操作，可能已過期或伺服器重新啟動過' };
    if (op.group_id !== groupId) return { code: 409, error: '這筆操作屬於其他群組，不能在目前的群組執行' };
    refresh(op);
    if (op.status === 'done') return { code: 200, op: view(op), already: true };
    if (op.status === 'executing') return { code: 409, error: '這筆操作正在寫入中，請勿重複確認' };
    if (op.status === 'expired') return { code: 410, error: STATUS_TEXT.expired };
    if (op.status !== 'pending') return { code: 409, error: STATUS_TEXT[op.status] || '這筆操作已不能執行' };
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
    refresh(op);
    if (op.status !== 'pending') return { code: 409, error: STATUS_TEXT[op.status] || '這筆操作已經不能取消' };
    op.status = 'cancelled';
    return { code: 200, op: view(op) };
  }

  function listConversation(convId, groupId) {
    return [...ops.values()]
      .filter((op) => op.conv_id === convId && op.group_id === groupId)
      .map(refresh)
      .sort((a, b) => a.created - b.created);
  }

  function latestByCode(convId, groupId, code) {
    const list = listConversation(convId, groupId).filter((op) => op.code === String(code).toUpperCase());
    return list.length ? list[list.length - 1] : null;
  }

  function cancelTurn(turnId) {
    const out = [];
    for (const op of ops.values()) {
      if (op.turn_id === turnId && op.status === 'pending') { op.status = 'cancelled'; out.push(op.id); }
    }
    return out;
  }

  function invalidateConversation(convId) {
    for (const op of ops.values()) if (op.conv_id === convId && op.status === 'pending') op.status = 'cancelled';
  }

  return { create, confirm, cancel, view, listConversation, latestByCode, cancelTurn, invalidateConversation, get: (id) => ops.get(id) };
};
