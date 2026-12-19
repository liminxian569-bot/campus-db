const clean = (schema) => {
  if (Array.isArray(schema)) return schema.map(clean);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) if (k !== 'additionalProperties') out[k] = clean(v);
  return out;
};

const scrub = (s) => String(s || '').replace(/AIza[0-9A-Za-z_-]{20,}/g, '[已隱藏]');

function httpError(status, body) {
  const e = new Error(scrub((body && body.error && body.error.message) || `HTTP ${status}`));
  e.status = status;
  e.reason = body && body.error && body.error.status;
  return e;
}

module.exports = {
  name: 'gemini',
  label: 'Gemini API',
  model: () => process.env.GEMINI_MODEL,
  missing: () => ['GEMINI_API_KEY', 'GEMINI_MODEL'].filter((k) => !process.env[k]),

  userMessage: (text) => ({ role: 'user', parts: [{ text }] }),
  isUserText: (m) => m.role === 'user' && m.parts.length > 0 && m.parts.every((p) => typeof p.text === 'string'),

  async call({ system, tools, history }) {
    const base = (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
    const url = `${base}/v1beta/models/${encodeURIComponent(process.env.GEMINI_MODEL)}:generateContent`;
    const declarations = tools.map((t) => (Object.keys(t.input_schema.properties || {}).length
      ? { name: t.name, description: t.description, parameters: clean(t.input_schema) }
      : { name: t.name, description: t.description }));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Number(process.env.GEMINI_TIMEOUT_MS) || 45000);
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: history,
          tools: [{ functionDeclarations: declarations }],
          toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
          generationConfig: { maxOutputTokens: 1024, temperature: 0.2 },
        }),
      });
    } finally {
      clearTimeout(timer);
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw httpError(res.status, body);
    const cand = body.candidates && body.candidates[0];
    if (!cand || !cand.content || !cand.content.parts) {
      const e = new Error('Gemini 沒有回覆內容，可能被安全機制擋下，請換個說法。');
      e.status = 'empty';
      throw e;
    }
    const parts = cand.content.parts;
    return {
      assistant: { role: 'model', parts },
      text: parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('\n').trim(),
      calls: parts.filter((p) => p.functionCall).map((p, i) => ({ id: p.functionCall.id || `call-${i}`, name: p.functionCall.name, input: p.functionCall.args || {}, nativeId: p.functionCall.id })),
    };
  },

  toolResults: (results) => [{
    role: 'user',
    parts: results.map((r) => ({ functionResponse: { ...(r.nativeId ? { id: r.nativeId } : {}), name: r.name, response: r.result } })),
  }],

  friendlyError(err) {
    if (err && err.name === 'AbortError') return 'Gemini API 回應逾時，請稍後再試。';
    if (err && err.status === 'empty') return err.message;
    const status = err && err.status;
    const msg = scrub(err && err.message);
    if (!status) return '無法連線到 Gemini API，請檢查網路連線。';
    if (/API key not valid|API_KEY_INVALID/i.test(msg) || status === 401) return 'Gemini API Key 無效，請檢查 web/.env 的 GEMINI_API_KEY。';
    if (status === 403) return '這組 Gemini API Key 沒有使用權限，請確認已在 Google AI Studio 啟用。';
    if (status === 404) return '找不到指定的 Gemini 模型，請檢查 web/.env 的 GEMINI_MODEL。';
    if (status === 429) return 'Gemini 免費額度已用完或呼叫太頻繁，請稍等一分鐘再試；每日額度會在太平洋時間午夜重置。';
    if (status >= 500) return 'Gemini 目前忙碌或暫時發生錯誤，請稍後再試。';
    if (status === 400) return `Gemini API 拒絕這次請求：${msg.slice(0, 120)}`;
    return `AI 助手發生錯誤：${msg.slice(0, 120)}`;
  },
};
