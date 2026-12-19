const crypto = require('crypto');
const { schemas } = require('./tools');

const MAX_MESSAGES = 20;
const MAX_ROUNDS = 6;
const CONFIRM = /(按|點|點擊|點選)\s*[「『]?\s*確認/;
const MONEY = /\d[\d,]*(\.\d+)?\s*(元|塊)/;
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

function today(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(d);
  return { date, weekday: WEEK[new Date(`${date}T12:00:00Z`).getUTCDay()] };
}

function systemPrompt(ctx) {
  const t = today();
  const members = ctx.members.map((m) => `${m.user_id}=${m.user_name}`).join('、') || '（目前沒有成員）';
  const me = ctx.me ? `${ctx.me.user_name}（user_id ${ctx.me.user_id}）` : '尚未設定';
  return [
    '你是「校園共同支出與分帳管理系統」裡的 AI 智慧分帳助手，一律使用繁體中文，回答簡潔。',
    `今天是 ${t.date}（星期${t.weekday}），時區 Asia/Taipei。「昨天」「上週」「這個月」都以這個日期換算。`,
    `目前群組：${ctx.group.group_name}（${ctx.group.group_type}，group_id ${ctx.group.group_id}）。成員（user_id=姓名）：${members}。`,
    ctx.me
      ? `目前使用者就是 ${me}。使用者說「我」「我付的」「我還他」時，直接用 user_id ${ctx.me.user_id}，不要再詢問身分。`
      : '目前使用者的身分尚未設定。使用者說「我付的」「我還他」時，請先詢問他是哪位成員，或請他在上方「我是」選單選擇。',
    '規則：',
    '1. 所有帳務數字都必須來自工具查詢結果，不可捏造成員、支出、還款或金額。查不到就照實說。',
    '2. 要新增支出或還款時，資料齊全就直接呼叫 prepare_ 開頭的工具建立預覽（記支出用 prepare_equal_expense 或 prepare_custom_expense，記還款用 prepare_settlement），不要只用文字描述。預覽不會寫入資料庫，必須由使用者在網頁上按「確認」。在系統告知寫入成功之前，絕對不可以說「已記帳」「已完成」。',
    '3. 付款人、金額、分攤成員、項目、還款人或收款人任何一項不明確時，先詢問使用者，不要猜。人名對不到成員時，請使用者確認。',
    '4. 自訂分攤加總和總額不一致時，告訴使用者差額並詢問，不可自行調整金額。',
    '5. 還款建議以貪婪法簡化債務、減少轉帳次數，不可宣稱一定是最少轉帳次數。',
    '6. 你不能刪除群組、移除成員或刪除支出，這些請使用者在網頁上手動操作。也不能執行任意 SQL。',
    '7. 金額以「元」表示。需要比較多筆資料時，可以用 Markdown 表格。',
    '8. 系統目前沒有正式登入機制，群組選擇只是展示用的操作範圍，不是身分驗證。',
    '9. 呼叫工具時，成員一律填 user_id 數字（例如付款人 payer_id、分攤 participant_ids），日期用 YYYY-MM-DD。查欠款用 get_group_balances，問誰該還誰用 get_settlement_suggestions，月報表用 get_monthly_report。',
    '10. 平分時付款人自己通常也要分攤：使用者說「N 個人平分」「大家平分」時，participant_ids 要包含付款人；人數和成員數相同就是全部成員。',
    '11. 網頁上的預覽卡片本身就是確認步驟：付款人、金額、項目、分攤成員都清楚時，直接呼叫 prepare_ 工具，不要先用文字請使用者確認。',
    '12. 帳務問題一律先呼叫查詢工具再回答；還款建議與欠款查詢看的是目前全部帳目，不需要詢問時間範圍。',
    '13. 只有使用者明確要記一筆支出或還款時才建立預覽；只是詢問還款建議、欠款或報表時，只回答查詢結果，不要建立預覽。',
    '範例：使用者說「我付了 600 元午餐，大家平分」且身分是 user_id 1、成員 1~3 → 直接呼叫 prepare_equal_expense({title:"午餐", amount:600, category:"餐飲", expense_date:今天, payer_id:1, participant_ids:[1,2,3]})，再用一句話說明已建立預覽、請按「確認寫入」。',
    '範例：使用者說「A 還 B 300 元」→ 直接呼叫 prepare_settlement，from_user_id 填 A、to_user_id 填 B。',
  ].join('\n');
}

const PROVIDERS = {
  anthropic: './providers/anthropic',
  claude: './providers/anthropic',
  gemini: './providers/gemini',
  ollama: './providers/ollama',
};

function providerName() {
  const p = String(process.env.AI_PROVIDER || '').trim().toLowerCase();
  if (p === 'mock' || (!p && process.env.AI_MODE === 'mock')) return 'mock';
  if (PROVIDERS[p]) return p === 'claude' ? 'anthropic' : p;
  if (p) return 'unknown';
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
  return 'none';
}

function createAgent({ db, pending, execute }) {
  const sessions = new Map();

  function provider() {
    const name = providerName();
    return PROVIDERS[name] ? require(PROVIDERS[name]) : null;
  }

  function mode() {
    const name = providerName();
    if (name === 'mock') return 'mock';
    const p = provider();
    if (!p || p.missing().length) return 'off';
    return p.name === 'anthropic' ? 'claude' : p.name;
  }

  function status() {
    const name = providerName();
    const m = mode();
    if (m === 'mock') return { mode: m, provider: 'mock', note: '模擬模式：用固定規則解析指令，不是真實 AI 模型' };
    if (name === 'unknown') return { mode: 'off', provider: process.env.AI_PROVIDER, error: 'AI_PROVIDER 只能是 gemini、ollama、anthropic 或 mock' };
    if (name === 'none') return { mode: 'off', provider: null, missing: ['AI_PROVIDER'] };
    const p = provider();
    if (m === 'off') return { mode: m, provider: p.name, label: p.label, missing: p.missing() };
    return { mode: m, provider: p.name, label: p.label, model: p.model() };
  }

  function offMessage() {
    const s = status();
    if (s.error) return `${s.error}。原本的記帳功能不受影響。`;
    if (!s.provider) return 'AI 助手尚未設定，請在 web/.env 設定 AI_PROVIDER（gemini、ollama、anthropic 或 mock）。原本的記帳功能不受影響。';
    return `AI 助手尚未設定完成，請在 web/.env 填入 ${s.missing.join('、')}。原本的記帳功能不受影響。`;
  }

  function session(convId, groupId) {
    const prov = providerName();
    let s = sessions.get(convId);
    if (!s || s.groupId !== groupId || s.provider !== prov) {
      if (s) pending.invalidateConversation(convId);
      s = { id: convId, groupId, provider: prov, messages: [], notes: [], draft: null, updated: Date.now() };
      sessions.set(convId, s);
    }
    s.updated = Date.now();
    for (const [k, v] of sessions) if (Date.now() - v.updated > 6 * 3600 * 1000) sessions.delete(k);
    return s;
  }

  function reset(convId) {
    pending.invalidateConversation(convId);
    sessions.delete(convId);
  }

  function note(convId, text) {
    const s = sessions.get(convId);
    if (s) s.notes.push(text);
  }

  async function context(groupId, meId) {
    const group = await db.group(groupId);
    if (!group) { const e = new Error('找不到這個群組'); e.status = 400; throw e; }
    const members = (await db.members(groupId)).data;
    const me = members.find((m) => m.user_id === meId) || null;
    return { group, members, me };
  }

  function trim(p, messages) {
    while (messages.length > MAX_MESSAGES) messages.shift();
    while (messages.length && !p.isUserText(messages[0])) messages.shift();
  }

  async function chat({ convId, groupId, meId, message }) {
    const m = mode();
    if (m === 'off') return { reply: null, error: offMessage(), code: 503 };
    const s = session(convId, groupId);
    const ctx = { ...(await context(groupId, meId)), groupId, convId };
    const trace = { sql: [], pending: [], ui: {}, tools: [] };
    const call = async (name, input) => {
      const r = await execute(name, input, ctx);
      trace.tools.push(name);
      trace.sql.push(...r.sql);
      if (r.pending) trace.pending.push(pending.view(r.pending));
      if (r.ui) Object.assign(trace.ui, r.ui);
      return r.result;
    };
    const text = (s.notes.length ? `［系統通知］${s.notes.splice(0).join('；')}\n\n` : '') + message;

    if (m === 'mock') {
      const reply = await require('./mock')({ s, ctx, call, message, today });
      return { reply: `【模擬模式】${reply}`, ...trace, mode: m };
    }

    const p = provider();
    trim(p, s.messages);
    const base = s.messages.length;
    s.messages.push(p.userMessage(text));
    const system = systemPrompt(ctx);
    let nudged = false;
    try {
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        const res = await p.call({ system, tools: schemas, history: s.messages });
        s.messages.push(res.assistant);
        if (!res.calls.length) {
          const unverified = !trace.tools.length && MONEY.test(res.text);
          const noCard = !trace.pending.length && CONFIRM.test(res.text);
          if ((unverified || noCard) && !nudged) {
            nudged = true;
            s.messages.push(p.userMessage(noCard
              ? '［系統通知］你要使用者按「確認」，但你沒有呼叫 prepare_ 開頭的工具，網頁上不會出現確認卡片。資料齊全就立刻呼叫對應的 prepare_ 工具；資料不齊就直接詢問缺少的部分。'
              : '［系統通知］你剛才的回答有金額，但這一輪沒有呼叫任何工具。請先用工具查詢資料庫，再根據查詢結果重新回答。'));
            continue;
          }
          trim(p, s.messages);
          if (unverified) return { reply: `${res.text}\n\n⚠ 這段回答沒有查詢資料庫，金額可能不正確，請以左側帳務資料為準。`, ...trace, mode: m, model: p.model(), unverified: true };
          return { reply: res.text || '（沒有回覆內容）', ...trace, mode: m, model: p.model() };
        }
        const results = [];
        for (const c of res.calls) {
          let result;
          if (!schemas.some((t) => t.name === c.name)) result = { ok: false, error: `沒有「${c.name}」這個工具，只能使用系統提供的工具。` };
          else {
            try { result = await call(c.name, c.input || {}); } catch (err) { result = { ok: false, error: `資料庫查詢失敗：${err.message}` }; }
          }
          results.push({ ...c, result });
        }
        s.messages.push(...p.toolResults(results));
      }
      s.messages.splice(base);
      return { reply: '這個問題需要太多步驟，請換個方式問我。', ...trace, mode: m, model: p.model() };
    } catch (err) {
      s.messages.splice(base);
      return { reply: null, error: p.friendlyError(err), code: 502, ...trace, mode: m };
    }
  }

  return { chat, status, reset, note, newId: () => crypto.randomUUID() };
}

module.exports = { createAgent, systemPrompt, today, providerName };
