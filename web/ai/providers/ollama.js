const { timeoutSignal } = require('./util');

const stripThink = (s) => String(s || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
const base = () => (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');

module.exports = {
  name: 'ollama',
  label: 'Ollama',
  model: () => process.env.OLLAMA_MODEL,
  missing: () => ['OLLAMA_MODEL'].filter((k) => !process.env[k]),
  streams: true,

  userMessage: (text) => ({ role: 'user', content: text }),
  assistantMessage: (text) => ({ role: 'assistant', content: text }),

  async call({ system, tools, history, signal, onText }) {
    const stream = typeof onText === 'function';
    const t = timeoutSignal(Number(process.env.OLLAMA_TIMEOUT_MS) || 180000, signal);
    try {
      const res = await fetch(`${base()}/api/chat`, {
        method: 'POST',
        signal: t.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: process.env.OLLAMA_MODEL,
          messages: [{ role: 'system', content: system }, ...history],
          tools: tools.map((x) => ({ type: 'function', function: { name: x.name, description: x.description, parameters: x.input_schema } })),
          stream,
          think: false,
          options: { temperature: 0.2, num_ctx: Number(process.env.OLLAMA_NUM_CTX) || 8192, num_predict: Number(process.env.AI_MAX_OUTPUT_TOKENS) || 1024 },
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const e = new Error(body.error || `HTTP ${res.status}`);
        e.status = res.status;
        throw e;
      }
      let content = '';
      let toolCalls = [];
      let usage = null;
      if (stream) {
        const decoder = new TextDecoder();
        let buf = '';
        const handle = (line) => {
          if (!line.trim()) return;
          const d = JSON.parse(line);
          if (d.error) { const e = new Error(d.error); e.status = 500; throw e; }
          const m = d.message || {};
          if (m.content) { content += m.content; onText(m.content); }
          if (m.tool_calls) toolCalls = toolCalls.concat(m.tool_calls);
          if (d.done) usage = { input: d.prompt_eval_count || 0, output: d.eval_count || 0 };
        };
        for await (const chunk of res.body) {
          buf += decoder.decode(chunk, { stream: true });
          let i;
          while ((i = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 1); }
        }
        handle(buf);
      } else {
        const d = await res.json();
        content = (d.message && d.message.content) || '';
        toolCalls = (d.message && d.message.tool_calls) || [];
        usage = { input: d.prompt_eval_count || 0, output: d.eval_count || 0 };
      }
      const calls = toolCalls.map((c, i) => {
        let input = c.function && c.function.arguments;
        if (typeof input === 'string') { try { input = JSON.parse(input); } catch (e) { input = {}; } }
        return { id: `call-${i}`, name: c.function && c.function.name, input: input || {} };
      });
      return {
        assistant: { role: 'assistant', content: stripThink(content), ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
        text: stripThink(content),
        calls,
        usage,
      };
    } catch (err) {
      if (t.timedOut()) { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }
      throw err;
    } finally {
      t.clear();
    }
  },

  toolResults: (results) => results.map((r) => ({ role: 'tool', tool_name: r.name, content: JSON.stringify(r.result) })),

  retry(err, attempt) {
    if (!err || err.name === 'AbortError' || err.name === 'TimeoutError') return null;
    if (err.status >= 500 && /unexpectedly stopped|terminated/i.test(err.message) && attempt < 1) return 1500;
    return null;
  },

  async check() {
    const res = await fetch(`${base()}/api/tags`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e; }
    const body = await res.json();
    const want = process.env.OLLAMA_MODEL;
    const names = (body.models || []).map((m) => m.name);
    if (!names.some((n) => n === want || n === `${want}:latest`)) { const e = new Error(`model "${want}" not found`); e.status = 404; throw e; }
    return '已連線，模型已下載';
  },

  friendlyError(err) {
    const model = process.env.OLLAMA_MODEL;
    if (err && err.name === 'TimeoutError') return 'Ollama 回應逾時。本地模型在 CPU 上可能很慢，可改用較小的模型或提高 OLLAMA_TIMEOUT_MS。';
    const status = err && err.status;
    const msg = String((err && err.message) || '');
    if (!status) return '無法連線到 Ollama，請確認已安裝並開啟 Ollama（預設位址 http://127.0.0.1:11434）。';
    if (status === 404 || /not found/i.test(msg)) return `Ollama 找不到模型 ${model}，請先在命令列執行「ollama pull ${model}」。`;
    if (/does not support tools/i.test(msg)) return `模型 ${model} 不支援工具呼叫，請改用 qwen3 等標示 tools 的模型。`;
    if (/unexpectedly stopped|terminated|memory/i.test(msg)) return 'Ollama 模型意外停止，可能是記憶體不足，請關閉其他程式或改用較小的模型。';
    return `Ollama 發生錯誤：${msg.slice(0, 120)}`;
  },
};
