const { monthFromText } = require('./dates');

const SUGGEST = /還款建議|怎麼還|如何還|應該.{0,6}還|誰.{0,4}還給誰|轉帳.{0,4}(建議|方式)|最簡單.{0,6}還|結清.{0,4}(方式|建議)/;
const BALANCE = /欠|餘額|結清|應收|應付|帳務狀況|淨額|多少錢沒還/;
const REPORT = /月報|這個?月|本月|上個?月|\d{1,2}\s*月.{0,8}(支出|花|分析|統計|類別|比例|代墊|報表|總共)|(支出|花費).{0,6}(分析|統計|比例)|哪一?類|代墊最多/;
const EXPENSES = /支出紀錄|最近.{0,6}(支出|記帳|紀錄)|記了哪些|有哪些支出|列出.{0,4}支出/;
const WRITE = /付了|付的|我付|先付|幫忙付|代墊了|墊了|記一筆|幫我記|記帳|還給|還了|還他|還她|還款(?!建議)|平分|分攤|均分|AA|買了|花了|出了|改成|改為|修改|換成|更正|只有.{0,12}(分|兩|三|四)|不用分|也要分|加上|取消|算了|不要了|不記了/;
const GREETING = /^(你好|您好|嗨|哈囉|hi|hello|早安|午安|晚安|謝謝|感謝|thanks?)[!！。.~～\s]*$/i;

function intentOf(message, ctx = {}) {
  const m = String(message);
  const query = new Set();
  const suggest = SUGGEST.test(m);
  if (suggest) query.add('suggest');
  if (!suggest && BALANCE.test(m)) query.add('balance');
  if (REPORT.test(m)) query.add('report');
  if (EXPENSES.test(m)) query.add('expenses');
  const write = WRITE.test(m.replace(SUGGEST, ''));
  const month = query.has('report') || query.has('expenses') ? monthFromText(m) : null;
  if (query.has('report') && !month) query.delete('report');
  const followUp = !!ctx.askedQuestion;
  return { write, followUp, query: write ? new Set() : query, month, greeting: GREETING.test(m.trim()) };
}

function satisfied(intent, calls) {
  const ok = (name, test = () => true) => calls.some((c) => c.name === name && c.result && c.result.ok && test(c));
  const missing = [];
  if (intent.query.has('balance') && !ok('get_group_balances') && !ok('get_settlement_suggestions')) missing.push('balance');
  if (intent.query.has('suggest') && !ok('get_settlement_suggestions')) missing.push('suggest');
  if (intent.query.has('report') && !ok('get_monthly_report', (c) => c.result.year === intent.month.year && c.result.month === intent.month.month)) missing.push('report');
  if (intent.query.has('expenses') && !ok('get_expenses') && !ok('get_monthly_report')) missing.push('expenses');
  return missing;
}

const REQUIRED_TOOL = {
  balance: (i) => ['get_group_balances', {}],
  suggest: (i) => ['get_settlement_suggestions', {}],
  report: (i) => ['get_monthly_report', { year: i.month.year, month: i.month.month }],
  expenses: (i) => ['get_expenses', i.month ? { year: i.month.year, month: i.month.month, limit: 15 } : { limit: 10 }],
};

const r2 = (n) => Math.round(Number(n) * 100) / 100;

function harvest(value, set) {
  if (value === null || value === undefined) return;
  if (typeof value === 'number') { set.add(r2(value)); set.add(r2(Math.abs(value))); return; }
  if (typeof value === 'string') { for (const n of numbersIn(value)) { set.add(n); set.add(Math.abs(n)); } return; }
  if (Array.isArray(value)) { value.forEach((v) => harvest(v, set)); return; }
  if (typeof value === 'object') Object.values(value).forEach((v) => harvest(v, set));
}

function numbersIn(text) {
  return [...String(text).matchAll(/[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?|[+-]?\d+(?:\.\d+)?/g)].map((x) => r2(x[0].replace(/,/g, '')));
}

function claims(text) {
  let t = String(text)
    .replace(/例如[：:]?\s*(「[^」]*」[、，,\s]*)+/g, ' ')
    .replace(/\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?/g, ' ')
    .replace(/\d{4}\s*年/g, ' ')
    .replace(/\d{1,2}\s*[月日號點時]/g, ' ')
    .replace(/\bP\d+\b/gi, ' ')
    .replace(/第\s*\d+\s*(版|筆|名|步|次)/g, ' ')
    .replace(/(user_id|編號|ID)\s*[:：=]?\s*\d+/gi, ' ')
    .replace(/^\s*\d+[.、)]\s/gm, ' ')
    .replace(/\d+\s*(筆|位|人|次|個|張|則|輪|分鐘|秒|天|週|周|成員|項|類)/g, ' ');
  const out = [];
  for (const x of t.matchAll(/[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?|[+-]?\d+(?:\.\d+)?/g)) {
    const n = r2(x[0].replace(/,/g, ''));
    if (Number.isInteger(n) && Math.abs(n) <= 12) continue;
    out.push({ raw: x[0], value: n });
  }
  return out;
}

const CN_MONEY = /[零〇一二兩三四五六七八九十百千萬]{2,}\s*(?:元|塊)|[一二兩三四五六七八九十]\s*(?:元|塊)/g;

function ungrounded(text, allowed) {
  const bad = claims(text).filter((c) => !allowed.has(c.value) && !allowed.has(Math.abs(c.value)));
  for (const m of String(text).matchAll(CN_MONEY)) bad.push({ raw: m[0], value: NaN, chinese: true });
  return bad;
}

const PERSON_FIELDS = {
  get_group_balances: (r) => r.members.flatMap((m) => [[m.paid, [m.name]], [m.owed, [m.name]], [m.net_balance, [m.name]]]),
  get_settlement_suggestions: (r) => r.suggestions.map((x) => [x.amount, [x.from, x.to]]),
  get_monthly_report: (r) => r.members.flatMap((m) => [[m.paid, [m.name]], [m.owed, [m.name]], [m.month_diff, [m.name]]]),
};

function bindings(calls, previews) {
  const bound = new Map();
  const free = new Set();
  const bind = (v, names) => {
    const k = Math.abs(r2(v));
    if (!bound.has(k)) bound.set(k, new Set());
    names.forEach((n) => bound.get(k).add(n));
  };
  for (const c of calls) {
    if (!c.result || !c.result.ok) continue;
    if (PERSON_FIELDS[c.name]) PERSON_FIELDS[c.name](c.result).forEach(([v, names]) => bind(v, names));
    if (c.name === 'get_monthly_report') { free.add(Math.abs(r2(c.result.total))); c.result.categories.forEach((x) => { free.add(Math.abs(r2(x.amount))); free.add(Math.abs(r2(x.percent))); }); }
    if (c.name === 'get_group_balances') free.add(Math.abs(r2(c.result.balance_sum)));
    if (c.name === 'get_expenses') c.result.expenses.forEach((e) => free.add(Math.abs(r2(e.amount))));
  }
  for (const op of previews) {
    const p = op.preview;
    if (!p) continue;
    free.add(Math.abs(r2(p.amount)));
    if (p.shares) p.shares.forEach((x) => bind(x.amount, [x.name]));
    if (p.from) { bind(p.from_after, [p.from]); bind(p.to_after, [p.to]); }
  }
  return { bound, free };
}

function misattributed(text, { bound, free }, memberNames, meName) {
  const out = [];
  const names = [...memberNames].sort((a, b) => b.length - a.length);
  for (const seg of String(text).split(/\n|。|；|;|，|、|,\s/)) {
    let who = names.filter((n) => seg.includes(n));
    if (!who.length && meName && /你/.test(seg)) who = [meName];
    if (!who.length) continue;
    for (const c of claims(seg)) {
      const k = Math.abs(c.value);
      if (!bound.has(k) || free.has(k)) continue;
      const owners = bound.get(k);
      if (!who.some((n) => owners.has(n))) out.push({ raw: c.raw, said: who.join('、'), owners: [...owners].join('、') });
    }
  }
  return out;
}

const fmt = (n) => Number(n).toLocaleString('zh-TW', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

function render(name, r, ctx) {
  if (!r || !r.ok) return null;
  if (name === 'get_group_balances') {
    if (!r.members.length) return '這個群組還沒有成員。';
    const lines = r.members.map((m) => `| ${m.name} | ${m.net_balance > 0 ? '+' : ''}${fmt(m.net_balance)} | ${m.net_balance > 0 ? '別人欠他' : m.net_balance < 0 ? '他欠別人' : '已結清'} |`);
    const me = r.me ? `\n\n**${r.me.name}**：${r.me.status}。` : '';
    return `目前每位成員的淨餘額（全部帳目，已含還款）：\n\n| 成員 | 淨餘額 | 狀態 |\n|---|---:|---|\n${lines.join('\n')}${me}`;
  }
  if (name === 'get_settlement_suggestions') {
    if (!r.suggestions.length) return '目前大家都已結清，不需要轉帳。';
    return `建議的還款方式（以貪婪法簡化債務、減少轉帳次數，只是建議、尚未發生）：\n\n${r.suggestions.map((x, i) => `${i + 1}. ${x.from} → ${x.to}：${fmt(x.amount)} 元`).join('\n')}`;
  }
  if (name === 'get_monthly_report') {
    if (!r.categories.length) return `${r.year} 年 ${r.month} 月沒有任何支出。`;
    const cats = r.categories.map((c) => `| ${c.category} | ${c.count} | ${fmt(c.amount)} | ${c.percent}% |`).join('\n');
    const mem = r.members.map((m) => `| ${m.name} | ${fmt(m.paid)} | ${fmt(m.owed)} | ${m.month_diff > 0 ? '+' : ''}${fmt(m.month_diff)} |`).join('\n');
    return `${r.year} 年 ${r.month} 月共支出 **${fmt(r.total)} 元**，最多的是「${r.top_category}」。\n\n| 類別 | 筆數 | 金額 | 比例 |\n|---|---:|---:|---:|\n${cats}\n\n| 成員 | 本月代墊 | 本月應付 | 本月差額 |\n|---|---:|---:|---:|\n${mem}\n\n本月差額只算這個月的支出、不含還款，不等於目前欠款。`;
  }
  if (name === 'get_expenses') {
    if (!r.expenses.length) return `${r.kind}：沒有資料。`;
    return `${r.kind}：\n\n| 日期 | 項目 | 金額 | 付款人 |\n|---|---|---:|---|\n${r.expenses.map((e) => `| ${e.date} | ${e.title} | ${fmt(e.amount)} | ${e.payer} |`).join('\n')}`;
  }
  if (name === 'get_group_members') {
    return `目前成員：${r.members.map((m) => m.name).join('、')}。`;
  }
  return null;
}

const SOURCE_LABEL = {
  get_group_members: () => 'GroupMembers 成員名單',
  get_group_balances: () => 'vw_MemberBalance 淨餘額',
  get_settlement_suggestions: () => 'sp_SuggestSettlements 還款建議',
  get_monthly_report: (c) => `sp_MonthlyReport ${c.result.year}/${c.result.month} 月報`,
  get_expenses: (c) => `Expenses 支出紀錄${c.result.year ? ` ${c.result.year}/${c.result.month}` : ''}`,
};

function sources(calls) {
  const seen = new Set();
  const out = [];
  for (const c of calls) {
    if (!c.result || !c.result.ok || !SOURCE_LABEL[c.name]) continue;
    const label = SOURCE_LABEL[c.name](c);
    if (seen.has(label)) continue;
    seen.add(label);
    out.push({ label, by: c.by || 'model' });
  }
  return out;
}

module.exports = { intentOf, satisfied, REQUIRED_TOOL, harvest, numbersIn, claims, ungrounded, bindings, misattributed, render, sources, CN_MONEY };
