const WRITE_PROCS = new Set([
  'sp_AddExpenseEqualSplit',
  'sp_AddExpenseCustomSplit',
  'sp_DeleteExpense',
  'sp_AddSettlement',
  'sp_AddInvoiceExpense',
  'sp_CreateGroup',
  'sp_DeleteGroup',
  'sp_AddMember',
  'sp_RemoveMember',
]);

const ACTIONS = [
  'EXPENSE_CREATE', 'INVOICE_EXPENSE_CREATE', 'EXPENSE_UPDATE', 'EXPENSE_DELETE',
  'SETTLEMENT_CREATE', 'SETTLEMENT_UPDATE', 'SETTLEMENT_DELETE',
  'GROUP_CREATE', 'GROUP_UPDATE', 'GROUP_DELETE',
  'MEMBER_ADD', 'MEMBER_UPDATE', 'MEMBER_REMOVE',
];

const CLEAR = [
  "EXEC sys.sp_set_session_context @key = N'audit_account_id', @value = NULL;",
  "EXEC sys.sp_set_session_context @key = N'audit_source', @value = NULL;",
  "EXEC sys.sp_set_session_context @key = N'audit_ref', @value = NULL;",
].join('\n');

function createAudit(sql) {
  async function execWrite(pool, actor, proc, inputs) {
    if (!WRITE_PROCS.has(proc)) throw new Error(`不允許的寫入程序：${proc}`);
    if (!actor || !Number.isInteger(actor.accountId) || actor.accountId <= 0) {
      throw Object.assign(new Error('請先登入'), { status: 401 });
    }
    const r = pool.request();
    r.input('audit_account_id', sql.Int, actor.accountId);
    r.input('audit_source', sql.VarChar(10), actor.source === 'ai' ? 'ai' : 'manual');
    r.input('audit_ref', sql.NVarChar(64), actor.ref ? String(actor.ref).slice(0, 64) : null);
    for (const [name, type, value] of inputs) {
      if (!/^[a-z_]+$/.test(name) || name.startsWith('audit_')) throw new Error(`參數名稱不合法：${name}`);
      r.input(name, type, value);
    }
    const args = inputs.map(([name]) => `@${name} = @${name}`).join(', ');
    const text = [
      "EXEC sys.sp_set_session_context @key = N'audit_account_id', @value = @audit_account_id;",
      "EXEC sys.sp_set_session_context @key = N'audit_source', @value = @audit_source;",
      "EXEC sys.sp_set_session_context @key = N'audit_ref', @value = @audit_ref;",
      'BEGIN TRY',
      `  EXEC dbo.${proc} ${args};`,
      'END TRY',
      'BEGIN CATCH',
      CLEAR,
      '  THROW;',
      'END CATCH;',
      CLEAR,
    ].join('\n');
    return r.query(text);
  }

  const parseJson = (s) => {
    if (s === null || s === undefined) return null;
    try { return JSON.parse(s); } catch (e) { return null; }
  };

  async function list(pool, f) {
    const r = await pool.request()
      .input('group_id', sql.Int, f.groupId || null)
      .input('account_id', sql.Int, f.accountId || null)
      .input('action_type', sql.VarChar(30), f.action || null)
      .input('source', sql.VarChar(10), f.source || null)
      .input('date_from', sql.Date, f.from || null)
      .input('date_to', sql.Date, f.to || null)
      .input('page', sql.Int, f.page)
      .input('page_size', sql.Int, f.pageSize)
      .execute('sp_GetAuditLogs');
    const total = r.recordsets[0][0].total;
    const rows = r.recordsets[1].map((x) => ({ ...x, old_value: parseJson(x.old_value), new_value: parseJson(x.new_value) }));
    return { total, page: f.page, page_size: f.pageSize, rows };
  }

  async function options(pool) {
    const r = await pool.request().execute('sp_GetAuditFilterOptions');
    return { operators: r.recordsets[0], groups: r.recordsets[1], actions: r.recordsets[2] };
  }

  return { execWrite, list, options, ACTIONS };
}

module.exports = { createAudit, ACTIONS };
