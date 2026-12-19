const stripThink = (s) => String(s || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();

module.exports = {
  name: 'ollama',
  label: 'Ollama 本地模型',
  model: () => process.env.OLLAMA_MODEL,
  missing: () => ['OLLAMA_MODEL'].filter((k) => !process.env[k]),

  userMessage: (text) => ({ role: 'user', content: text }),
  isUserText: (m) => m.role === 'user',

  async call({ system, tools, history }) {
    const base = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Number(process.env.OLLAMA_TIMEOUT_MS) || 180000);
    let res;
    try {
      res = await fetch(`${base}/api/chat`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: process.env.OLLAMA_MODEL,
          messages: [{ role: 'system', content: system }, ...history],
          tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })),
          stream: false,
          think: false,
          options: { temperature: 0.2, num_ctx: Number(process.env.OLLAMA_NUM_CTX) || 8192 },
        }),
      });
    } finally {
      clearTimeout(timer);
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = new Error(body.error || `HTTP ${res.status}`);
      e.status = res.status;
      throw e;
    }
    const m = body.message || {};
    const calls = (m.tool_calls || []).map((c, i) => {
      let input = c.function && c.function.arguments;
      if (typeof input === 'string') { try { input = JSON.parse(input); } catch (e) { input = {}; } }
      return { id: `call-${i}`, name: c.function && c.function.name, input: input || {} };
    });
    return {
      assistant: { role: 'assistant', content: stripThink(m.content), ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}) },
      text: stripThink(m.content),
      calls,
    };
  },

  toolResults: (results) => results.map((r) => ({ role: 'tool', tool_name: r.name, content: JSON.stringify(r.result) })),

  friendlyError(err) {
    const model = process.env.OLLAMA_MODEL;
    if (err && err.name === 'AbortError') return 'Ollama 回應逾時。本地模型在 CPU 上可能很慢，可改用較小的模型或提高 OLLAMA_TIMEOUT_MS。';
    const status = err && err.status;
    const msg = String(err && err.message || '');
    if (!status) return '無法連線到 Ollama，請確認已安裝並開啟 Ollama（預設位址 http://127.0.0.1:11434）。';
    if (status === 404 || /not found/i.test(msg)) return `Ollama 找不到模型 ${model}，請先在命令列執行「ollama pull ${model}」。`;
    if (/does not support tools/i.test(msg)) return `模型 ${model} 不支援工具呼叫，請改用 qwen3 等標示 tools 的模型。`;
    return `Ollama 發生錯誤：${msg.slice(0, 120)}`;
  },
};
