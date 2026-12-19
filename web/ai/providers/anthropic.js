let Anthropic = null;
let client = null;

const scrub = (s) => String(s || '').replace(/sk-ant-[A-Za-z0-9_-]+/g, '[已隱藏]');

module.exports = {
  name: 'anthropic',
  label: 'Claude API',
  model: () => process.env.ANTHROPIC_MODEL,
  missing: () => ['ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL'].filter((k) => !process.env[k]),

  userMessage: (text) => ({ role: 'user', content: text }),
  isUserText: (m) => m.role === 'user' && typeof m.content === 'string',

  async call({ system, tools, history }) {
    if (!client) {
      Anthropic = require('@anthropic-ai/sdk');
      client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: Number(process.env.ANTHROPIC_TIMEOUT_MS) || 45000, maxRetries: 1 });
    }
    const res = await client.messages.create({
      model: process.env.ANTHROPIC_MODEL,
      max_tokens: 1024,
      system,
      tools,
      messages: history,
    });
    return {
      assistant: { role: 'assistant', content: res.content },
      text: res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim(),
      calls: res.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input })),
    };
  },

  toolResults: (results) => [{
    role: 'user',
    content: results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: JSON.stringify(r.result), is_error: r.result.ok === false })),
  }],

  friendlyError(err) {
    if (Anthropic && err instanceof Anthropic.APIConnectionTimeoutError) return 'Claude API 回應逾時，請稍後再試。';
    if (Anthropic && err instanceof Anthropic.APIConnectionError) return '無法連線到 Claude API，請檢查網路連線。';
    const status = err && err.status;
    const msg = scrub(err && err.message);
    if (status === 401) return 'Claude API Key 無效，請檢查 web/.env 的 ANTHROPIC_API_KEY。';
    if (status === 403) return '這組 Claude API Key 沒有使用權限。';
    if (status === 404) return '找不到指定的 Claude 模型，請檢查 web/.env 的 ANTHROPIC_MODEL。';
    if (status === 429) return 'Claude API 呼叫太頻繁或已達用量上限，請稍後再試。';
    if (status === 402 || /credit balance|billing/i.test(msg)) return 'Claude API 額度不足，請到 Anthropic Console 儲值。';
    if (status === 529 || /overloaded/i.test(msg)) return 'Claude 目前忙碌中，請稍後再試。';
    if (status >= 500) return 'Claude API 暫時發生錯誤，請稍後再試。';
    if (status === 400) return `Claude API 拒絕這次請求：${msg.slice(0, 120)}`;
    return `AI 助手發生錯誤：${msg.slice(0, 120)}`;
  },
};
