let Anthropic = null;
let client = null;

const scrub = (s) => String(s || '').replace(/sk-ant-[A-Za-z0-9_-]+/g, '[已隱藏]');

function getClient() {
  if (!client) {
    Anthropic = require('@anthropic-ai/sdk');
    client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: Number(process.env.ANTHROPIC_TIMEOUT_MS) || 45000, maxRetries: 0 });
  }
  return client;
}

module.exports = {
  name: 'anthropic',
  label: 'Claude',
  model: () => process.env.ANTHROPIC_MODEL,
  missing: () => ['ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL'].filter((k) => !process.env[k]),
  streams: true,

  userMessage: (text) => ({ role: 'user', content: text }),
  assistantMessage: (text) => ({ role: 'assistant', content: text }),

  async call({ system, tools, history, signal, onText }) {
    const api = getClient();
    const body = {
      model: process.env.ANTHROPIC_MODEL,
      max_tokens: Number(process.env.AI_MAX_OUTPUT_TOKENS) || 1024,
      system,
      tools,
      messages: history,
    };
    let res;
    if (typeof onText === 'function') {
      const stream = api.messages.stream(body, { signal });
      stream.on('text', (t) => onText(t));
      res = await stream.finalMessage();
    } else {
      res = await api.messages.create(body, { signal });
    }
    return {
      assistant: { role: 'assistant', content: res.content },
      text: res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim(),
      calls: res.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input })),
      usage: res.usage ? { input: res.usage.input_tokens || 0, output: res.usage.output_tokens || 0 } : null,
    };
  },

  toolResults: (results) => [{
    role: 'user',
    content: results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: JSON.stringify(r.result), is_error: r.result.ok === false })),
  }],

  retry(err, attempt) {
    if (!err || (Anthropic && err instanceof Anthropic.APIUserAbortError) || err.name === 'AbortError') return null;
    if (Anthropic && err instanceof Anthropic.APIConnectionTimeoutError) return null;
    const s = err.status;
    if ((s === 500 || s === 502 || s === 503 || s === 529 || (Anthropic && err instanceof Anthropic.APIConnectionError)) && attempt < 2) {
      return 1000 * 2 ** attempt + Math.floor(Math.random() * 300);
    }
    return null;
  },

  async check() {
    await getClient().models.retrieve(process.env.ANTHROPIC_MODEL, { timeout: 10000 });
    return '已連線，模型可用';
  },

  friendlyError(err) {
    getClient();
    if (err instanceof Anthropic.APIConnectionTimeoutError) return 'Claude API 回應逾時，請稍後再試。';
    if (err instanceof Anthropic.APIConnectionError) return '無法連線到 Claude API，請檢查網路連線。';
    const status = err && err.status;
    const msg = scrub(err && err.message);
    if (status === 401) return 'Claude API Key 無效，請檢查 web/.env 的 ANTHROPIC_API_KEY。';
    if (status === 403) return '這組 Claude API Key 沒有使用權限。';
    if (status === 404) return `找不到 Claude 模型「${process.env.ANTHROPIC_MODEL}」，請檢查 web/.env 的 ANTHROPIC_MODEL。`;
    if (status === 429) return 'Claude API 呼叫太頻繁或已達用量上限，請稍後再試。';
    if (status === 402 || /credit balance|billing/i.test(msg)) return 'Claude API 額度不足，請到 Anthropic Console 儲值。';
    if (status === 529 || /overloaded/i.test(msg)) return 'Claude 目前忙碌中（已自動重試），請稍後再試。';
    if (status >= 500) return 'Claude API 暫時發生錯誤（已自動重試），請稍後再試。';
    if (status === 400) return `Claude API 拒絕這次請求：${msg.slice(0, 120)}`;
    return `AI 助手發生錯誤：${msg.slice(0, 120)}`;
  },
};
