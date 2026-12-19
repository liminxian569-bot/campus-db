const CATEGORIES = ['水電', '網路', '日用品', '餐飲', '器材', '場地', '班費', '其他'];

const schemas = [
  {
    name: 'get_group_members',
    description: '查詢目前群組的成員名單（user_id 與姓名）。要把使用者說的人名對應到 user_id 時先呼叫這個工具。',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_group_balances',
    description: '查詢目前群組每位成員的淨餘額（來自資料庫 vw_MemberBalance）。net_balance 正數代表別人欠他，負數代表他欠別人。',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_expenses',
    description: '查詢目前群組最近的支出紀錄與每人分攤。可指定年月只看某個月。',
    input_schema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 30, description: '最多幾筆，預設 10' },
        year: { type: 'integer' },
        month: { type: 'integer', minimum: 1, maximum: 12 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_settlement_suggestions',
    description: '查詢還款建議（資料庫 sp_SuggestSettlements，以貪婪法簡化債務、減少轉帳次數，不保證是全域最少次數）。',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_monthly_report',
    description: '產生某年某月的月報表（資料庫 sp_MonthlyReport）：各類別筆數與金額、每位成員本月代墊與應付。',
    input_schema: {
      type: 'object',
      properties: { year: { type: 'integer' }, month: { type: 'integer', minimum: 1, maximum: 12 } },
      required: ['year', 'month'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_equal_expense',
    description: '建立「平均分攤支出」的待確認預覽，不會寫入資料庫。使用者必須在網頁上按「確認」才會寫入。資訊不足時不要呼叫，先詢問使用者。',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '支出項目名稱，例如：電費' },
        amount: { type: 'number', description: '總金額（元）' },
        category: { type: 'string', enum: CATEGORIES },
        expense_date: { type: 'string', description: 'YYYY-MM-DD，以 Asia/Taipei 時區換算' },
        payer_id: { type: 'integer' },
        participant_ids: { type: 'array', items: { type: 'integer' }, minItems: 1, description: '要分攤的成員 user_id' },
      },
      required: ['title', 'amount', 'category', 'expense_date', 'payer_id', 'participant_ids'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_custom_expense',
    description: '建立「自訂金額分攤支出」的待確認預覽，不會寫入資料庫。各人金額加總必須等於總額，不一致時工具會回傳差額，不可自行修改金額，請告訴使用者差額並詢問。',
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
    description: '建立「還款紀錄」的待確認預覽，不會寫入資料庫。from_user_id 是還錢的人，to_user_id 是收錢的人。',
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
];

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

function createExecutor({ db, pending }) {
  return async function execute(name, input, ctx) {
    const sqlLog = [];
    const run = async (p) => { const r = await p; sqlLog.push(r.sql); return r.data; };
    const memberMap = async () => {
      const list = await run(db.members(ctx.groupId));
      return new Map(list.map((m) => [m.user_id, m.user_name]));
    };
    const out = (result, extra = {}) => ({ result, sql: sqlLog, ...extra });
    input = input || {};

    switch (name) {
      case 'get_group_members': {
        const list = await run(db.members(ctx.groupId));
        return out({ ok: true, members: list.map((m) => ({ user_id: m.user_id, name: m.user_name, role: m.member_role === 'admin' ? '管理員' : '成員' })) });
      }
      case 'get_group_balances': {
        const rows = await run(db.balances(ctx.groupId));
        const sum = round2(rows.reduce((s, r) => s + Number(r.net_balance), 0));
        return out({
          ok: true,
          balance_sum: sum,
          note: 'net_balance 正數代表別人欠他（應收），負數代表他欠別人（應付），0 代表已結清。回答時直接使用 status 文字。',
          members: rows.map((r) => {
            const n = Number(r.net_balance);
            const status = n > 0 ? `別人欠他 ${n.toFixed(2)} 元` : n < 0 ? `他欠別人 ${(-n).toFixed(2)} 元` : '已結清';
            return { user_id: r.user_id, name: r.user_name, paid: Number(r.total_paid), owed: Number(r.total_owed), net_balance: n, status };
          }),
        });
      }
      case 'get_expenses': {
        const limit = Math.min(30, Math.max(1, Number(input.limit) || 10));
        const year = Number(input.year) || null;
        const month = Number(input.month) || null;
        if ((year || month) && !(year >= 2000 && year <= 2100 && month >= 1 && month <= 12)) return out(fail('年份或月份格式錯誤'));
        const rows = await run(db.expenses(ctx.groupId, { limit, year, month }));
        return out({ ok: true, expenses: rows.map((e) => ({ id: e.expense_id, date: e.expense_date, title: e.title, category: e.category, amount: Number(e.amount), payer: e.payer_name, shares: e.shares })) });
      }
      case 'get_settlement_suggestions': {
        const rows = await run(db.suggestions(ctx.groupId));
        return out({
          ok: true,
          note: '以貪婪法簡化債務、減少轉帳次數，不保證是全域最少次數',
          suggestions: rows.map((r) => ({ from_user_id: r.from_user_id, from: r.from_name, to_user_id: r.to_user_id, to: r.to_name, amount: Number(r.amount) })),
        });
      }
      case 'get_monthly_report': {
        const year = Number(input.year);
        const month = Number(input.month);
        if (!(Number.isInteger(year) && year >= 2000 && year <= 2100 && Number.isInteger(month) && month >= 1 && month <= 12)) return out(fail('年份或月份格式錯誤'));
        const { categories, members } = await run(db.report(ctx.groupId, year, month));
        const total = round2(categories.reduce((s, c) => s + Number(c['總金額']), 0));
        return out({
          ok: true,
          year, month, total,
          categories: categories.map((c) => ({ category: c['類別'], count: c['筆數'], amount: Number(c['總金額']), percent: total ? round2((Number(c['總金額']) / total) * 100) : 0 })),
          members: members.map((m) => ({ name: m['成員'], paid: Number(m['本月代墊']), owed: Number(m['本月應付']), diff: Number(m['本月差額']) })),
        }, { ui: { showReport: { year, month } } });
      }
      case 'prepare_equal_expense': {
        const names = await memberMap();
        const title = String(input.title || '').trim().slice(0, 100);
        const amount = Number(input.amount);
        const category = CATEGORIES.includes(input.category) ? input.category : '其他';
        const payer = Number(input.payer_id);
        const ids = [...new Set((input.participant_ids || []).map(Number))];
        if (!title) return out(fail('缺少支出項目名稱'));
        if (!validMoney(amount)) return out(fail('金額必須大於 0，且最多到小數點後兩位'));
        if (!validDate(input.expense_date)) return out(fail('日期格式錯誤，需為 YYYY-MM-DD'));
        if (!names.has(payer)) return out(fail(`付款人 user_id ${input.payer_id} 不是這個群組的成員`));
        if (!ids.length) return out(fail('至少要有一位分攤成員'));
        const unknown = ids.filter((id) => !names.has(id));
        if (unknown.length) return out(fail(`user_id ${unknown.join('、')} 不是這個群組的成員`));
        const shares = equalSplit(amount, ids).map((s) => ({ ...s, name: names.get(s.user_id) }));
        const op = pending.create(ctx, 'equal_expense', { title, amount, category, expense_date: input.expense_date, payer_id: payer, participant_ids: ids }, {
          kind: '平均分攤支出', title, amount, category, date: input.expense_date, payer: names.get(payer), shares,
        });
        return out({ ok: true, pending_id: op.id, status: '已建立預覽，等待使用者在網頁上按「確認」，尚未寫入資料庫', preview: op.preview }, { pending: op });
      }
      case 'prepare_custom_expense': {
        const names = await memberMap();
        const title = String(input.title || '').trim().slice(0, 100);
        const amount = Number(input.amount);
        const category = CATEGORIES.includes(input.category) ? input.category : '其他';
        const payer = Number(input.payer_id);
        const shares = (input.shares || []).map((s) => ({ user_id: Number(s.user_id), amount: Number(s.amount) }));
        if (!title) return out(fail('缺少支出項目名稱'));
        if (!validMoney(amount)) return out(fail('金額必須大於 0，且最多到小數點後兩位'));
        if (!validDate(input.expense_date)) return out(fail('日期格式錯誤，需為 YYYY-MM-DD'));
        if (!names.has(payer)) return out(fail(`付款人 user_id ${input.payer_id} 不是這個群組的成員`));
        if (!shares.length) return out(fail('至少要有一位分攤成員'));
        if (new Set(shares.map((s) => s.user_id)).size !== shares.length) return out(fail('同一位成員不能重複出現'));
        const unknown = shares.filter((s) => !names.has(s.user_id)).map((s) => s.user_id);
        if (unknown.length) return out(fail(`user_id ${unknown.join('、')} 不是這個群組的成員`));
        if (shares.some((s) => !validMoney(s.amount))) return out(fail('每個人的分攤金額都必須大於 0，且最多到小數點後兩位'));
        const sum = round2(shares.reduce((s, x) => s + x.amount, 0));
        if (sum !== round2(amount)) {
          return out(fail(`分攤加總 ${sum} 元，和總額 ${round2(amount)} 元差 ${round2(amount - sum)} 元。不可自行調整金額，請詢問使用者正確的分攤方式。`));
        }
        const op = pending.create(ctx, 'custom_expense', { title, amount, category, expense_date: input.expense_date, payer_id: payer, shares }, {
          kind: '自訂金額分攤支出', title, amount, category, date: input.expense_date, payer: names.get(payer),
          shares: shares.map((s) => ({ ...s, name: names.get(s.user_id) })),
        });
        return out({ ok: true, pending_id: op.id, status: '已建立預覽，等待使用者在網頁上按「確認」，尚未寫入資料庫', preview: op.preview }, { pending: op });
      }
      case 'prepare_settlement': {
        const from = Number(input.from_user_id);
        const to = Number(input.to_user_id);
        const amount = Number(input.amount);
        const rows = await run(db.balances(ctx.groupId));
        const bal = new Map(rows.map((r) => [r.user_id, { name: r.user_name, net: Number(r.net_balance) }]));
        if (!bal.has(from)) return out(fail(`還款人 user_id ${input.from_user_id} 不是這個群組的成員`));
        if (!bal.has(to)) return out(fail(`收款人 user_id ${input.to_user_id} 不是這個群組的成員`));
        if (from === to) return out(fail('還款人和收款人不能是同一人'));
        if (!validMoney(amount)) return out(fail('金額必須大於 0，且最多到小數點後兩位'));
        const f = bal.get(from); const t = bal.get(to);
        if (f.net >= 0) return out(fail(`${f.name} 目前沒有欠款（淨餘額 ${f.net}），不能記錄他還款`));
        if (amount > -f.net) return out(fail(`${f.name} 目前只欠 ${-f.net} 元，還款 ${amount} 元超過欠款`));
        if (t.net <= 0) return out(fail(`${t.name} 目前沒有應收款項（淨餘額 ${t.net}），不能收這筆還款`));
        if (amount > t.net) return out(fail(`${t.name} 目前只應收 ${t.net} 元，還款 ${amount} 元超過他的應收金額`));
        const op = pending.create(ctx, 'settlement', { from_user_id: from, to_user_id: to, amount }, {
          kind: '還款紀錄', from: f.name, to: t.name, amount, from_after: round2(f.net + amount), to_after: round2(t.net - amount),
        });
        return out({ ok: true, pending_id: op.id, status: '已建立預覽，等待使用者在網頁上按「確認」，尚未寫入資料庫', preview: op.preview }, { pending: op });
      }
      default:
        return out(fail(`沒有這個工具：${name}`));
    }
  };
}

module.exports = { schemas, createExecutor, CATEGORIES, equalSplit };
