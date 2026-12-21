const CATEGORIES = ['水電', '網路', '日用品', '餐飲', '器材', '場地', '班費', '其他'];

const schemas = [
  {
    name: 'get_group_members',
    description: '查詢成員名單。成員已列在系統提示中，通常不需要呼叫。',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_group_balances',
    description: '查詢每位成員目前的淨餘額（實際欠款，已含還款）。',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_expenses',
    description: '查詢支出明細與分攤；可指定年月。',
    input_schema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 30, description: '筆數' },
        year: { type: 'integer' },
        month: { type: 'integer', minimum: 1, maximum: 12 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_settlement_suggestions',
    description: '查詢還款建議（誰該還誰多少）。',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_monthly_report',
    description: '查詢某年某月的月報表：各類別金額與比例、每位成員本月代墊與應付。',
    input_schema: {
      type: 'object',
      properties: { year: { type: 'integer' }, month: { type: 'integer', minimum: 1, maximum: 12 } },
      required: ['year', 'month'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_equal_expense',
    description: '建立平均分攤支出的預覽（不寫入資料庫）。',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '項目名稱' },
        amount: { type: 'number', description: '總金額（元）' },
        category: { type: 'string', enum: CATEGORIES },
        expense_date: { type: 'string', description: 'YYYY-MM-DD' },
        payer_id: { type: 'integer' },
        participant_ids: { type: 'array', items: { type: 'integer' }, minItems: 1, description: '分攤成員' },
      },
      required: ['title', 'amount', 'category', 'expense_date', 'payer_id', 'participant_ids'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_custom_expense',
    description: '建立自訂金額分攤支出的預覽（不寫入資料庫）；加總須等於總額。',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        amount: { type: 'number' },
        category: { type: 'string', enum: CATEGORIES },
        expense_date: { type: 'string', description: 'YYYY-MM-DD' },
        payer_id: { type: 'integer' },
        shares: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: { user_id: { type: 'integer' }, amount: { type: 'number' } },
            required: ['user_id', 'amount'],
            additionalProperties: false,
          },
        },
      },
      required: ['title', 'amount', 'category', 'expense_date', 'payer_id', 'shares'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_settlement',
    description: '建立還款預覽（不寫入資料庫）。from_user_id 還錢給 to_user_id。',
    input_schema: {
      type: 'object',
      properties: {
        from_user_id: { type: 'integer' },
        to_user_id: { type: 'integer' },
        amount: { type: 'number' },
      },
      required: ['from_user_id', 'to_user_id', 'amount'],
      additionalProperties: false,
    },
  },
  {
    name: 'modify_preview',
    description: '修改尚未確認的預覽，只填要改的欄位；舊版會失效。',
    input_schema: {
      type: 'object',
      properties: {
        preview: { type: 'string', description: '預覽代號如 P1；只有一張時可省略' },
        title: { type: 'string' },
        amount: { type: 'number', description: '新的總金額（元）' },
        category: { type: 'string', enum: CATEGORIES },
        expense_date: { type: 'string', description: 'YYYY-MM-DD' },
        payer_id: { type: 'integer' },
        participant_ids: { type: 'array', items: { type: 'integer' }, minItems: 1, description: '改為平均分攤的成員' },
        shares: {
          type: 'array',
          minItems: 1,
          description: '改成自訂金額分攤',
          items: {
            type: 'object',
            properties: { user_id: { type: 'integer' }, amount: { type: 'number' } },
            required: ['user_id', 'amount'],
            additionalProperties: false,
          },
        },
        from_user_id: { type: 'integer', description: '還款人' },
        to_user_id: { type: 'integer', description: '收款人' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'cancel_preview',
    description: '取消尚未確認的預覽。',
    input_schema: {
      type: 'object',
      properties: { preview: { type: 'string', description: '預覽代號如 P1；只有一張時可省略' } },
      additionalProperties: false,
    },
  },
];

const READ_TOOLS = ['get_group_members', 'get_group_balances', 'get_expenses', 'get_settlement_suggestions', 'get_monthly_report'];
const WRITE_TOOLS = ['prepare_equal_expense', 'prepare_custom_expense', 'prepare_settlement', 'modify_preview', 'cancel_preview'];

const round2 = (n) => Math.round(n * 100) / 100;
const fail = (message) => ({ ok: false, error: message });
const validMoney = (n) => Number.isFinite(n) && n > 0 && n <= 99999999 && Math.abs(round2(n) - n) < 1e-9;
const validDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

function equalSplit(amount, ids) {
  const cents = Math.round(amount * 100);
  const each = Math.floor(cents / ids.length);
  const first = Math.min(...ids);
  return ids.map((id) => ({ user_id: id, amount: (id === first ? cents - each * (ids.length - 1) : each) / 100 }));
}

function describe(op) {
  const p = op.preview;
  const tag = `${op.code}${op.version > 1 ? `（第 ${op.version} 版）` : ''}`;
  if (op.type === 'settlement') return `${tag} 還款：${p.from} 還給 ${p.to} ${p.amount} 元`;
  const shares = p.shares.map((x) => `${x.name} ${x.amount}`).join('、');
  return `${tag} ${p.kind}：${p.title}（${p.category}）${p.amount} 元，${p.date}，付款人 ${p.payer}，分攤 ${shares}`;
}

function createExecutor({ db, pending }) {
  async function buildExpense(type, input, names) {
    const title = String(input.title || '').trim().slice(0, 100);
    const amount = Number(input.amount);
    const category = CATEGORIES.includes(input.category) ? input.category : '其他';
    const payer = Number(input.payer_id);
    if (!title) return fail('缺少支出項目名稱');
    if (!validMoney(amount)) return fail('金額必須大於 0，且最多到小數點後兩位');
    if (!validDate(input.expense_date)) return fail('日期格式錯誤，需為 YYYY-MM-DD');
    if (!names.has(payer)) return fail(`付款人 user_id ${input.payer_id} 不是這個群組的成員`);
    if (type === 'equal_expense') {
      const ids = [...new Set((input.participant_ids || []).map(Number))];
      if (!ids.length) return fail('至少要有一位分攤成員');
      const unknown = ids.filter((id) => !names.has(id));
      if (unknown.length) return fail(`user_id ${unknown.join('、')} 不是這個群組的成員`);
      const shares = equalSplit(amount, ids).map((x) => ({ ...x, name: names.get(x.user_id) }));
      return {
        ok: true,
        type,
        params: { title, amount, category, expense_date: input.expense_date, payer_id: payer, participant_ids: ids },
        preview: { kind: '平均分攤支出', title, amount, category, date: input.expense_date, payer: names.get(payer), shares },
      };
    }
    const shares = (input.shares || []).map((x) => ({ user_id: Number(x.user_id), amount: Number(x.amount) }));
    if (!shares.length) return fail('至少要有一位分攤成員');
    if (new Set(shares.map((x) => x.user_id)).size !== shares.length) return fail('同一位成員不能重複出現');
    const unknown = shares.filter((x) => !names.has(x.user_id)).map((x) => x.user_id);
    if (unknown.length) return fail(`user_id ${unknown.join('、')} 不是這個群組的成員`);
    if (shares.some((x) => !validMoney(x.amount))) return fail('每個人的分攤金額都必須大於 0，且最多到小數點後兩位');
    const sum = round2(shares.reduce((t, x) => t + x.amount, 0));
    if (sum !== round2(amount)) {
      return fail(`分攤加總 ${sum} 元，和總額 ${round2(amount)} 元差 ${round2(Math.abs(amount - sum))} 元。不可自行調整金額，請詢問使用者正確的分攤方式。`);
    }
    return {
      ok: true,
      type,
      params: { title, amount, category, expense_date: input.expense_date, payer_id: payer, shares },
      preview: {
        kind: '自訂金額分攤支出', title, amount, category, date: input.expense_date, payer: names.get(payer),
        shares: shares.map((x) => ({ ...x, name: names.get(x.user_id) })),
      },
    };
  }

  async function buildSettlement(input, rows) {
    const from = Number(input.from_user_id);
    const to = Number(input.to_user_id);
    const amount = Number(input.amount);
    const bal = new Map(rows.map((r) => [r.user_id, { name: r.user_name, net: Number(r.net_balance) }]));
    if (!bal.has(from)) return fail(`還款人 user_id ${input.from_user_id} 不是這個群組的成員`);
    if (!bal.has(to)) return fail(`收款人 user_id ${input.to_user_id} 不是這個群組的成員`);
    if (from === to) return fail('還款人和收款人不能是同一人');
    if (!validMoney(amount)) return fail('金額必須大於 0，且最多到小數點後兩位');
    const f = bal.get(from); const t = bal.get(to);
    if (f.net >= 0) return fail(`${f.name} 目前沒有欠款（淨餘額 ${f.net} 元），不能記錄他還款`);
    if (amount > -f.net) return fail(`${f.name} 目前只欠 ${round2(-f.net)} 元，還款 ${amount} 元超過欠款`);
    if (t.net <= 0) return fail(`${t.name} 目前沒有應收款項（淨餘額 ${t.net} 元），不能收這筆還款`);
    if (amount > t.net) return fail(`${t.name} 目前只應收 ${t.net} 元，還款 ${amount} 元超過他的應收金額`);
    return {
      ok: true,
      type: 'settlement',
      params: { from_user_id: from, to_user_id: to, amount },
      preview: { kind: '還款紀錄', from: f.name, to: t.name, amount, from_after: round2(f.net + amount), to_after: round2(t.net - amount) },
    };
  }

  function pick(ctx, code) {
    const list = pending.listConversation(ctx.convId, ctx.groupId);
    if (code) {
      const op = pending.latestByCode(ctx.convId, ctx.groupId, code);
      if (!op) return { error: `找不到預覽 ${code}` };
      return { op };
    }
    const open = list.filter((op) => op.status === 'pending');
    if (open.length === 1) return { op: open[0] };
    if (!open.length) {
      const last = list[list.length - 1];
      if (last && last.status === 'done') return { error: `最近的 ${last.code} 已經寫入資料庫，不能用修改預覽變更已寫入的紀錄；需要調整請到左側手動處理或新增一筆` };
      return { error: '目前沒有尚未確認的預覽可以修改' };
    }
    return { error: `目前有 ${open.length} 張尚未確認的預覽，請先問使用者要改哪一張：${open.map(describe).join('；')}`, ambiguous: true };
  }

  const STATE_ERR = {
    done: '已經寫入資料庫，不能用修改預覽變更已寫入的紀錄',
    cancelled: '已經取消',
    superseded: '已經被新版本取代',
    expired: '已超過 10 分鐘有效期限',
    failed: '寫入失敗，請重新建立',
    executing: '正在寫入中',
  };

  return async function execute(name, input, ctx) {
    const sqlLog = [];
    const run = async (p) => { const r = await p; sqlLog.push(r.sql); return r.data; };
    const memberMap = async () => {
      const list = await run(db.members(ctx.groupId));
      return new Map(list.map((m) => [m.user_id, m.user_name]));
    };
    const out = (result, extra = {}) => ({ result, sql: sqlLog, ...extra });
    const created = (op, extra = {}) => out({
      ok: true,
      preview_code: op.code,
      version: op.version,
      status: '預覽已建立，尚未寫入資料庫；使用者必須在網頁上按「確認寫入」',
      preview: op.preview,
    }, { pending: op, ...extra });
    input = input && typeof input === 'object' ? input : {};

    switch (name) {
      case 'get_group_members': {
        const list = await run(db.members(ctx.groupId));
        return out({ ok: true, members: list.map((m) => ({ user_id: m.user_id, name: m.user_name, role: m.member_role === 'admin' ? '管理員' : '成員' })) });
      }
      case 'get_group_balances': {
        const rows = await run(db.balances(ctx.groupId));
        const sum = round2(rows.reduce((t, r) => t + Number(r.net_balance), 0));
        const members = rows.map((r) => {
          const n = Number(r.net_balance);
          const status = n > 0 ? `別人欠他 ${n.toFixed(2)} 元` : n < 0 ? `他欠別人 ${(-n).toFixed(2)} 元` : '已結清';
          return { user_id: r.user_id, name: r.user_name, paid: Number(r.total_paid), owed: Number(r.total_owed), net_balance: n, status };
        });
        const me = ctx.me ? members.find((m) => m.user_id === ctx.me.user_id) : null;
        return out({
          ok: true,
          kind: '成員淨餘額（全部帳目，已含還款）',
          balance_sum: sum,
          note: 'net_balance 正數代表別人欠他（應收），負數代表他欠別人（應付），0 代表已結清。這是目前的實際欠款，不是月報表的本月差額。回答時直接使用 status 文字。',
          me: me ? { name: me.name, status: me.status, net_balance: me.net_balance } : null,
          members,
        });
      }
      case 'get_expenses': {
        const limit = Math.min(30, Math.max(1, Number(input.limit) || 10));
        const year = Number(input.year) || null;
        const month = Number(input.month) || null;
        if ((year || month) && !(year >= 2000 && year <= 2100 && month >= 1 && month <= 12)) return out(fail('年份或月份格式錯誤'));
        const rows = await run(db.expenses(ctx.groupId, { limit, year, month }));
        return out({
          ok: true,
          kind: year ? `${year} 年 ${month} 月的支出紀錄` : '最近的支出紀錄',
          year, month,
          expenses: rows.map((e) => ({ id: e.expense_id, date: e.expense_date, title: e.title, category: e.category, amount: Number(e.amount), payer: e.payer_name, shares: e.shares })),
        });
      }
      case 'get_settlement_suggestions': {
        const rows = await run(db.suggestions(ctx.groupId));
        return out({
          ok: true,
          kind: '還款建議（依目前淨餘額計算）',
          note: '以貪婪法簡化債務、減少轉帳次數，不保證是全域最少次數。這只是建議，不是已發生的還款。',
          suggestions: rows.map((r) => ({ from_user_id: r.from_user_id, from: r.from_name, to_user_id: r.to_user_id, to: r.to_name, amount: Number(r.amount) })),
        });
      }
      case 'get_monthly_report': {
        const year = Number(input.year);
        const month = Number(input.month);
        if (!(Number.isInteger(year) && year >= 2000 && year <= 2100 && Number.isInteger(month) && month >= 1 && month <= 12)) return out(fail('年份或月份格式錯誤'));
        const { categories, members } = await run(db.report(ctx.groupId, year, month));
        const total = round2(categories.reduce((t, c) => t + Number(c['總金額']), 0));
        const top = categories.length ? categories.reduce((a, c) => (Number(c['總金額']) > Number(a['總金額']) ? c : a)) : null;
        return out({
          ok: true,
          kind: `${year} 年 ${month} 月月報表`,
          year, month, total,
          top_category: top ? top['類別'] : null,
          note: 'members 的 month_diff 是「本月代墊減本月應付」，只算這個月的支出、不含還款，不是目前的欠款。',
          categories: categories.map((c) => ({ category: c['類別'], count: c['筆數'], amount: Number(c['總金額']), percent: total ? round2((Number(c['總金額']) / total) * 100) : 0 })),
          members: members.map((m) => ({ name: m['成員'], paid: Number(m['本月代墊']), owed: Number(m['本月應付']), month_diff: Number(m['本月差額']) })),
        }, { ui: { showReport: { year, month } } });
      }
      case 'prepare_equal_expense':
      case 'prepare_custom_expense': {
        const names = await memberMap();
        const b = await buildExpense(name === 'prepare_equal_expense' ? 'equal_expense' : 'custom_expense', input, names);
        if (!b.ok) return out(b);
        return created(pending.create(ctx, b.type, b.params, b.preview));
      }
      case 'prepare_settlement': {
        const rows = await run(db.balances(ctx.groupId));
        const b = await buildSettlement(input, rows);
        if (!b.ok) return out(b);
        return created(pending.create(ctx, b.type, b.params, b.preview));
      }
      case 'modify_preview': {
        const t = pick(ctx, input.preview);
        if (t.error) return out(fail(t.error));
        const old = t.op;
        if (old.status !== 'pending') return out(fail(`${old.code} ${STATE_ERR[old.status] || '已不能修改'}`));
        let b;
        if (old.type === 'settlement') {
          if (input.shares || input.participant_ids || input.payer_id || input.title) return out(fail(`${old.code} 是還款預覽，只能修改還款人、收款人或金額`));
          const rows = await run(db.balances(ctx.groupId));
          b = await buildSettlement({ ...old.params, ...pickDefined(input, ['from_user_id', 'to_user_id', 'amount']) }, rows);
        } else {
          if (input.from_user_id || input.to_user_id) return out(fail(`${old.code} 是支出預覽，沒有還款人或收款人`));
          const names = await memberMap();
          const base = { ...old.params, ...pickDefined(input, ['title', 'amount', 'category', 'expense_date', 'payer_id']) };
          let type = old.type;
          if (input.shares) { type = 'custom_expense'; base.shares = input.shares; delete base.participant_ids; }
          else if (input.participant_ids) { type = 'equal_expense'; base.participant_ids = input.participant_ids; delete base.shares; }
          else if (old.type === 'custom_expense' && input.amount !== undefined && Number(input.amount) !== old.params.amount) {
            return out(fail(`${old.code} 是自訂金額分攤，改總金額時也要提供每個人的新金額，或改成平均分攤（提供 participant_ids）。請詢問使用者。`));
          }
          b = await buildExpense(type, base, names);
        }
        if (!b.ok) return out(b);
        const op = pending.create(ctx, b.type, b.params, b.preview, old);
        return created(op, { superseded: [old.id] });
      }
      case 'cancel_preview': {
        const t = pick(ctx, input.preview);
        if (t.error) return out(fail(t.error));
        const r = pending.cancel(t.op.id, ctx.groupId);
        if (r.code !== 200) return out(fail(`${t.op.code} ${r.error}`));
        return out({ ok: true, status: `${t.op.code} 已取消，沒有寫入資料庫` }, { cancelled: [t.op.id] });
      }
      default:
        return out(fail(`沒有這個工具：${name}`));
    }
  };
}

function pickDefined(obj, keys) {
  const o = {};
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') o[k] = obj[k];
  return o;
}

module.exports = { schemas, createExecutor, CATEGORIES, equalSplit, describe, READ_TOOLS, WRITE_TOOLS };
