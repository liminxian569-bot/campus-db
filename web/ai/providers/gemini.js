const { timeoutSignal } = require('./util');

const clean = (schema) => {
  if (Array.isArray(schema)) return schema.map(clean);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) if (k !== 'additionalProperties') out[k] = clean(v);
  return out;
};

const scrub = (s) => String(s || '').replace(/AIza[0-9A-Za-z_-]{20,}/g, '[已隱藏]');
const base = () => (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');

function httpError(status, body) {
  const e = new Error(scrub((body && body.error && body.error.message) || `HTTP ${status}`));
  e.status = status;
  e.reason = body && body.error && body.error.status;
  const info = body && body.error && Array.isArray(body.error.details)
    ? body.error.details.find((d) => d && d.retryDelay) : null;
  if (info) e.retryAfterMs = Math.round(parseFloat(info.retryDelay) * 1000) || null;
  return e;
}

function merge(parts, incoming) {
  for (const p of incoming || []) {
    const last = parts[parts.length - 1];
    if (typeof p.text === 'string' && !p.functionCall && !p.thought && last && typeof last.text === 'string' && !last.functionCall && !last.thought) {
      last.text += p.text;
      if (p.thoughtSignature) last.thoughtSignature = p.thoughtSignature;
    } else {
      parts.push({ ...p });
    }
  }
}

async function readSse(res, onChunk) {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      onChunk(JSON.parse(data));
    }
  }
}

module.exports = {
  name: 'gemini',
  label: 'Gemini',
  model: () => process.env.GEMINI_MODEL,
  missing: () => ['GEMINI_API_KEY', 'GEMINI_MODEL'].filter((k) => !process.env[k]),
  streams: true,

  userMessage: (text) => ({ role: 'user', parts: [{ text }] }),
  assistantMessage: (text) => ({ role: 'model', parts: [{ text }] }),

  async call({ system, tools, history, signal, onText }) {
    const model = encodeURIComponent(process.env.GEMINI_MODEL);
    const stream = typeof onText === 'function';
    const url = `${base()}/v1beta/models/${model}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`;
    const declarations = tools.map((t) => (Object.keys(t.input_schema.properties || {}).length
      ? { name: t.name, description: t.description, parameters: clean(t.input_schema) }
      : { name: t.name, description: t.description }));
    const t = timeoutSignal(Number(process.env.GEMINI_TIMEOUT_MS) || 45000, signal);
    try {
      const res = await fetch(url, {
        method: 'POST',
        signal: t.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: history,
          tools: [{ functionDeclarations: declarations }],
          toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
          generationConfig: { maxOutputTokens: Number(process.env.AI_MAX_OUTPUT_TOKENS) || 1024, temperature: 0.2 },
        }),
      });
      if (!res.ok) throw httpError(res.status, await res.json().catch(() => ({})));
      const parts = [];
      let usage = null;
      let finish = null;
      if (stream) {
        await readSse(res, (chunk) => {
          if (chunk.error) throw httpError(chunk.error.code || 500, chunk);
          const cand = chunk.candidates && chunk.candidates[0];
          if (chunk.usageMetadata) usage = chunk.usageMetadata;
          if (!cand) return;
          if (cand.finishReason) finish = cand.finishReason;
          const incoming = (cand.content && cand.content.parts) || [];
          merge(parts, incoming);
          const text = incoming.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('');
          if (text) onText(text);
        });
      } else {
        const body = await res.json();
        const cand = body.candidates && body.candidates[0];
        usage = body.usageMetadata || null;
        finish = cand && cand.finishReason;
        merge(parts, cand && cand.content && cand.content.parts);
      }
      if (!parts.length) {
        const e = new Error(finish === 'SAFETY' || finish === 'PROHIBITED_CONTENT' ? 'Gemini 的安全機制擋下了這次回覆，請換個說法。' : 'Gemini 沒有回覆內容，請再試一次。');
        e.status = 'empty';
        throw e;
      }
      return {
        assistant: { role: 'model', parts },
        text: parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('').trim(),
        calls: parts.filter((p) => p.functionCall).map((p, i) => ({ id: p.functionCall.id || `call-${i}`, name: p.functionCall.name, input: p.functionCall.args || {}, nativeId: p.functionCall.id })),
        usage: usage ? { input: (usage.promptTokenCount || 0) + (usage.toolUsePromptTokenCount || 0), output: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0), cached: usage.cachedContentTokenCount || 0 } : null,
      };
    } catch (err) {
      if (t.timedOut()) { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }
      throw err;
    } finally {
      t.clear();
    }
  },

  toolResults: (results) => [{
    role: 'user',
    parts: results.map((r) => ({ functionResponse: { ...(r.nativeId ? { id: r.nativeId } : {}), name: r.name, response: r.result } })),
  }],

  retry(err, attempt) {
    if (!err || err.name === 'AbortError' || err.name === 'TimeoutError') return null;
    if (err.status === 429) {
      if (attempt >= 1) return null;
      const wait = err.retryAfterMs || 4000;
      return wait <= 15000 ? wait : null;
    }
    if (!err.status || err.status === 500 || err.status === 502 || err.status === 503 || err.status === 504) {
      return attempt < 2 ? 1000 * 2 ** attempt + Math.floor(Math.random() * 300) : null;
    }
    return null;
  },

  async check() {
    const res = await fetch(`${base()}/v1beta/models/${encodeURIComponent(process.env.GEMINI_MODEL)}`, {
      headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw httpError(res.status, await res.json().catch(() => ({})));
    return '已連線，模型可用';
  },

  friendlyError(err) {
    if (err && err.name === 'TimeoutError') return `Gemini 超過 ${Math.round((Number(process.env.GEMINI_TIMEOUT_MS) || 45000) / 1000)} 秒沒有回應，請稍後再試。`;
    if (err && err.status === 'empty') return err.message;
    const status = err && err.status;
    const msg = scrub(err && err.message);
    if (!status) return '無法連線到 Gemini API，請檢查網路連線後再試。';
    if (/API key not valid|API_KEY_INVALID/i.test(msg) || status === 401) return 'Gemini API Key 無效，請檢查 web/.env 的 GEMINI_API_KEY。';
    if (status === 403) return '這組 Gemini API Key 沒有使用權限，請確認已在 Google AI Studio 啟用。';
    if (status === 404) return `找不到 Gemini 模型「${process.env.GEMINI_MODEL}」，請檢查 web/.env 的 GEMINI_MODEL。`;
    if (status === 429) {
      const sec = err.retryAfterMs ? `約 ${Math.ceil(err.retryAfterMs / 1000)} 秒後` : '稍等一分鐘後';
      return `Gemini 免費額度已用完或呼叫太頻繁，請${sec}再試；每日額度會在太平洋時間午夜重置。系統不會自動改用付費模型。`;
    }
    if (status >= 500) return 'Gemini 目前忙碌或暫時發生錯誤（已自動重試），請稍後再試。';
    if (status === 400) return `Gemini API 拒絕這次請求：${msg.slice(0, 120)}`;
    return `AI 助手發生錯誤：${msg.slice(0, 120)}`;
  },
};
