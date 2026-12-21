module.exports = (poolPromise, sql) => {
  const pool = () => poolPromise;

  async function members(groupId) {
    const r = (await pool()).request().input('g', sql.Int, groupId);
    const out = await r.query(
      `SELECT u.user_id, u.user_name, gm.member_role
       FROM GroupMembers gm JOIN Users u ON u.user_id = gm.user_id
       WHERE gm.group_id = @g ORDER BY u.user_id`);
    return { data: out.recordset, sql: `SELECT user_id, user_name FROM GroupMembers JOIN Users WHERE group_id = ${groupId}` };
  }

  async function group(groupId) {
    const out = await (await pool()).request().input('g', sql.Int, groupId)
      .query('SELECT group_id, group_name, group_type FROM ExpenseGroups WHERE group_id = @g');
    return out.recordset[0] || null;
  }

  async function balances(groupId) {
    const out = await (await pool()).request().input('g', sql.Int, groupId).query(
      `SELECT user_id, user_name, total_paid, total_owed, settled_out, settled_in, net_balance
       FROM vw_MemberBalance WHERE group_id = @g ORDER BY net_balance DESC`);
    return { data: out.recordset, sql: `SELECT * FROM vw_MemberBalance WHERE group_id = ${groupId}` };
  }

  async function expenses(groupId, { limit = 10, year, month } = {}) {
    const r = (await pool()).request().input('g', sql.Int, groupId).input('n', sql.Int, limit);
    let where = 'e.group_id = @g';
    if (year && month) {
      r.input('s', sql.Date, `${year}-${String(month).padStart(2, '0')}-01`);
      where += ' AND e.expense_date >= @s AND e.expense_date < DATEADD(MONTH, 1, @s)';
    }
    const out = await r.query(
      `SELECT TOP (@n) e.expense_id, e.title, e.amount, e.category,
              CONVERT(char(10), e.expense_date, 23) AS expense_date, p.user_name AS payer_name,
              (SELECT STRING_AGG(CONCAT(u.user_name, ' ', s.share_amount), N'、')
                 FROM ExpenseShares s JOIN Users u ON u.user_id = s.user_id
                 WHERE s.expense_id = e.expense_id) AS shares
       FROM Expenses e JOIN Users p ON p.user_id = e.payer_id
       WHERE ${where}
       ORDER BY e.expense_date DESC, e.expense_id DESC`);
    return { data: out.recordset, sql: `SELECT TOP ${limit} … FROM Expenses JOIN ExpenseShares WHERE group_id = ${groupId}${year ? ` AND ${year}-${month}` : ''}` };
  }

  async function suggestions(groupId) {
    const out = await (await pool()).request().input('group_id', sql.Int, groupId).execute('sp_SuggestSettlements');
    return { data: out.recordset, sql: `EXEC sp_SuggestSettlements @group_id = ${groupId}` };
  }

  async function report(groupId, year, month) {
    const out = await (await pool()).request()
      .input('group_id', sql.Int, groupId).input('year', sql.Int, year).input('month', sql.Int, month)
      .execute('sp_MonthlyReport');
    return {
      data: { categories: out.recordsets[0], members: out.recordsets[1] },
      sql: `EXEC sp_MonthlyReport @group_id = ${groupId}, @year = ${year}, @month = ${month}`,
    };
  }

  async function addEqual(groupId, p) {
    const list = p.participant_ids.join(',');
    const text = `EXEC sp_AddExpenseEqualSplit ${groupId}, ${p.payer_id}, N'${p.title}', ${p.amount}, N'${p.category}', '${p.expense_date}', N'${list}'`;
    const out = await (await pool()).request()
      .input('group_id', sql.Int, groupId)
      .input('payer_id', sql.Int, p.payer_id)
      .input('title', sql.NVarChar(100), p.title)
      .input('amount', sql.Decimal(10, 2), p.amount)
      .input('category', sql.NVarChar(20), p.category)
      .input('expense_date', sql.Date, p.expense_date)
      .input('participants', sql.NVarChar(400), list)
      .execute('sp_AddExpenseEqualSplit')
      .catch((e) => { e.sqlText = text; throw e; });
    return { data: out.recordset[0], sql: text };
  }

  async function addCustom(groupId, p) {
    const json = JSON.stringify(p.shares.map((s) => ({ user_id: s.user_id, amount: s.amount })));
    const text = `EXEC sp_AddExpenseCustomSplit ${groupId}, ${p.payer_id}, N'${p.title}', ${p.amount}, N'${p.category}', '${p.expense_date}', N'${json}'`;
    const out = await (await pool()).request()
      .input('group_id', sql.Int, groupId)
      .input('payer_id', sql.Int, p.payer_id)
      .input('title', sql.NVarChar(100), p.title)
      .input('amount', sql.Decimal(10, 2), p.amount)
      .input('category', sql.NVarChar(20), p.category)
      .input('expense_date', sql.Date, p.expense_date)
      .input('shares', sql.NVarChar(sql.MAX), json)
      .execute('sp_AddExpenseCustomSplit')
      .catch((e) => { e.sqlText = text; throw e; });
    return { data: out.recordset[0], sql: text };
  }

  async function addSettlement(groupId, p) {
    const text = `EXEC sp_AddSettlement ${groupId}, ${p.from_user_id}, ${p.to_user_id}, ${p.amount}`;
    const out = await (await pool()).request()
      .input('group_id', sql.Int, groupId)
      .input('from_user_id', sql.Int, p.from_user_id)
      .input('to_user_id', sql.Int, p.to_user_id)
      .input('amount', sql.Decimal(10, 2), p.amount)
      .execute('sp_AddSettlement')
      .catch((e) => { e.sqlText = text; throw e; });
    return { data: out.recordset[0], sql: text };
  }

  return { members, group, balances, expenses, suggestions, report, addEqual, addCustom, addSettlement };
};
