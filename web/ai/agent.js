const crypto = require('crypto');
const { schemas } = require('./tools');

const MAX_MESSAGES = 20;
const MAX_ROUNDS = 6;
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
    '你是「校園共同支出與分帳管理系統」裡的 Claude AI 智慧分帳助手，一律使用繁體中文，回答簡潔。',
    `今天是 ${t.date}（星期${t.weekday}），時區 Asia/Taipei。「昨天」「上週」「這個月」都以這個日期換算。`,
    `目前群組：${ctx.group.group_name}（${ctx.group.group_type}，group_id ${ctx.group.group_id}）。成員（user_id=姓名）：${members}。`,
    `目前使用者的身分：${me}。使用者說「我付的」「我還他」時，若身分尚未設定，請先詢問他是哪位成員，或請他在上方「我是」選單選擇。`,
    '規則：',
    '1. 所有帳務數字都必須來自工具查詢結果，不可捏造成員、支出、還款或金額。查不到就照實說。',
    '2. 要新增支出或還款時，只能呼叫 prepare_ 開頭的工具建立預覽。預覽不會寫入資料庫，必須由使用者在網頁上按「確認」。在系統告知寫入成功之前，絕對不可以說「已記帳」「已完成」。',
    '3. 付款人、金額、分攤成員、項目、還款人或收款人任何一項不明確時，先詢問使用者，不要猜。人名對不到成員時，請使用者確認。',
    '4. 自訂分攤加總和總額不一致時，告訴使用者差額並詢問，不可自行調整金額。',
    '5. 還款建議以貪婪法簡化債務、減少轉帳次數，不可宣稱一定是最少轉帳次數。',
    '6. 你不能刪除群組、移除成員或刪除支出，這些請使用者在網頁上手動操作。也不能執行任意 SQL。',
    '7. 金額以「元」表示。需要比較多筆資料時，可以用 Markdown 表格。',
    '8. 系統目前沒有正式登入機制，群組選擇只是展示用的操作範圍，不是身分驗證。',
  ].join('\n');
}

function trim(messages) {
  while (messages.length > MAX_MESSAGES) messages.shift();
  while (messages.length && !(messages[0].role === 'user' && typeof messages[0].content === 'string')) messages.shift();
}

function friendlyError(err, Anthropic) {
  const scrub = (s) => String(s || '').replace(/sk-ant-[A-Za-z0-9_\-]+/g, '[已隱藏]');
  if (Anthropic && err instanceof Anthropic.APIConnectionTimeoutError) return 'Claude API 回應逾時，請稍後再試。';
  if (Anthropic && err instanceof Anthropic.APIConnectionError) return '無法連線到 Claude API，請檢查網路連線。';
  const status = err && err.status;
  const msg = scrub(err && err.message);
  if (status === 401) return 'Claude API Key 無效，請檢查 web/.env 的 ANTHROPIC_API_KEY。';
  if (status === 403) return '這組 API Key 沒有使用權限。';
  if (status === 404) return '找不到指定的模型，請檢查 web/.env 的 ANTHROPIC_MODEL。';
  if (status === 429) return '呼叫太頻繁或已達用量上限，請稍後再試。';
  if (status === 402 || /credit balance|billing/i.test(msg)) return 'Claude API 額度不足，請到 Anthropic Console 儲值。';
  if (status === 529 || /overloaded/i.test(msg)) return 'Claude 目前忙碌中，請稍後再試。';
  if (status >= 500) return 'Claude API 暫時發生錯誤，請稍後再試。';
  if (status === 400) return `Claude API 拒絕這次請求：${msg.slice(0, 120)}`;
  return `AI 助手發生錯誤：${msg.slice(0, 120)}`;
}

function createAgent({ db, pending, execute }) {
  const sessions = new Map();
  let Anthropic = null;
  let client = null;

  function mode() {
    if (process.env.AI_MODE === 'mock') return 'mock';
    if (process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_MODEL) return 'claude';
    return 'off';
  }

  function getClient() {
    if (!client) {
      Anthropic = require('@anthropic-ai/sdk');
      client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: Number(process.env.ANTHROPIC_TIMEOUT_MS) || 45000, maxRetries: 1 });
    }
    return client;
  }

  function status() {
    const m = mode();
    if (m === 'claude') return { mode: m, model: process.env.ANTHROPIC_MODEL };
    if (m === 'mock') return { mode: m, note: '模擬模式：用固定規則解析指令，不是真實 Claude' };
    const missing = [!process.env.ANTHROPIC_API_KEY && 'ANTHROPIC_API_KEY', !process.env.ANTHROPIC_MODEL && 'ANTHROPIC_MODEL'].filter(Boolean);
    return { mode: m, missing };
  }

  function session(convId, groupId) {
    let s = sessions.get(convId);
    if (!s || s.groupId !== groupId) {
      if (s) pending.invalidateConversation(convId);
      s = { id: convId, groupId, messages: [], notes: [], draft: null, updated: Date.now() };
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

  async function chat({ convId, groupId, meId, message }) {
    const m = mode();
    if (m === 'off') return { reply: null, error: 'AI 助手尚未設定，請在 web/.env 填入 ANTHROPIC_API_KEY 與 ANTHROPIC_MODEL。原本的記帳功能不受影響。', code: 503 };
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

    trim(s.messages);
    const base = s.messages.length;
    s.messages.push({ role: 'user', content: text });
    const api = getClient();
    try {
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        const res = await api.messages.create({
          model: process.env.ANTHROPIC_MODEL,
          max_tokens: 1024,
          system: systemPrompt(ctx),
          tools: schemas,
          messages: s.messages,
        });
        s.messages.push({ role: 'assistant', content: res.content });
        if (res.stop_reason !== 'tool_use') {
          const reply = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
          trim(s.messages);
          return { reply: reply || '（沒有回覆內容）', ...trace, mode: m };
        }
        const results = [];
        for (const b of res.content.filter((x) => x.type === 'tool_use')) {
          let result;
          try { result = await call(b.name, b.input); } catch (err) { result = { ok: false, error: `資料庫查詢失敗：${err.message}` }; }
          results.push({ type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(result), is_error: result.ok === false });
        }
        s.messages.push({ role: 'user', content: results });
      }
      s.messages.push({ role: 'assistant', content: '這個問題需要太多步驟，請換個方式問我。' });
      return { reply: '這個問題需要太多步驟，請換個方式問我。', ...trace, mode: m };
    } catch (err) {
      s.messages.splice(base);
      return { reply: null, error: friendlyError(err, Anthropic), code: 502, ...trace, mode: m };
    }
  }

  return { chat, status, reset, note, newId: () => crypto.randomUUID() };
}

module.exports = { createAgent, systemPrompt, today, friendlyError };
