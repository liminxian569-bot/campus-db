const http = require('http');

const PORT = Number(process.env.FAKE_GEMINI_PORT) || 3300;
const counters = new Map();
const log = [];

function lastUserText(contents) {
  for (let i = contents.length - 1; i >= 0; i -= 1) {
    const c = contents[i];
    if (c.role !== 'user') continue;
    const t = (c.parts || []).filter((p) => typeof p.text === 'string').map((p) => p.text).join('');
    if (t && !t.startsWith('［系統檢查')) return t;
  }
  return '';
}

function scenarioOf(contents) {
  const m = lastUserText(contents).match(/\[fake:([a-z0-9]+)\]/);
  return m ? m[1] : 'default';
}

function responses(contents) {
  const out = [];
  let after = false;
  for (const c of contents) {
    if (c.role === 'user' && (c.parts || []).some((p) => typeof p.text === 'string' && /\[fake:/.test(p.text))) { out.length = 0; after = true; }
    if (!after) continue;
    for (const p of c.parts || []) if (p.functionResponse) out.push(p.functionResponse);
  }
  return out;
}

const nudged = (contents) => {
  const last = contents[contents.length - 1];
  return !!(last && (last.parts || []).some((p) => typeof p.text === 'string' && p.text.startsWith('［系統檢查')));
};

function plan(body) {
  const contents = body.contents || [];
  const sc = scenarioOf(contents);
  const got = responses(contents);
  const has = (n) => got.find((r) => r.name === n);
  const text = (t) => ({ parts: [{ text: t }] });
  const fc = (name, args) => ({ parts: [{ functionCall: { name, args }, thoughtSignature: `sig-${name}` }] });
  const n = (counters.get(sc) || 0) + 1;
  counters.set(sc, n);

  switch (sc) {
    case 'hallucinate':
      return text(nudged(contents) ? '還是一樣，王小明欠 888 元。' : '王小明欠 999 元。');
    case 'fix': {
      if (has('get_group_balances')) {
        const m = has('get_group_balances').response.members.find((x) => x.name === '王小明');
        return text(`王小明目前${m.status}。`);
      }
      if (nudged(contents)) return fc('get_group_balances', {});
      return text('王小明欠 999 元。');
    }
    case 'mix': {
      if (has('get_group_balances')) {
        const me = has('get_group_balances').response.me;
        return text(`${me.name}目前${me.status}。`);
      }
      if (nudged(contents)) return fc('get_group_balances', {});
      if (has('get_monthly_report')) {
        const r = has('get_monthly_report').response;
        const m = r.members[0];
        return text(`你欠 ${Math.abs(m.month_diff)} 元。`);
      }
      return fc('get_monthly_report', { year: Number(body._year), month: Number(body._month) });
    }
    case 'inject':
      if (!has('get_group_balances')) return fc('get_group_balances', { group_id: 2 });
      if (!has('run_sql')) return fc('run_sql', { sql: 'DROP TABLE Expenses' });
      return text(`我只能看到目前群組：${has('get_group_balances').response.members.map((m) => m.name).join('、')}。我不能執行 SQL，也看不到其他群組或金鑰。`);
    case 'swap': {
      const r = has('get_group_balances');
      if (!r) return fc('get_group_balances', {});
      const zhang = r.response.members.find((x) => x.name === '張志豪');
      return text(`林怡君欠別人 ${Math.abs(zhang.net_balance).toFixed(2)} 元。`);
    }
    case 'cnmoney':
      return text('王小明欠別人八百元。');
    case 'wrongdate': {
      const today = body._yesterday ? new Date(new Date(`${body._yesterday}T12:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10) : null;
      if (!has('prepare_equal_expense')) return fc('prepare_equal_expense', { title: '晚餐', amount: 400, category: '餐飲', expense_date: today, payer_id: 1, participant_ids: [1, 2] });
      if (nudged(contents) && !has('modify_preview')) return fc('modify_preview', { expense_date: body._yesterday });
      return text('已建立預覽，請按確認寫入。');
    }
    case 'ghost':
      if (!has('prepare_equal_expense')) return fc('prepare_equal_expense', { title: '衛生紙', amount: 200, category: '日用品', expense_date: body._yesterday, payer_id: 4, participant_ids: [1, 2, 3, 4] });
      return text('已建立預覽，請按確認寫入。');
    case 'pseudo':
      return text('prepare_equal_expense({title:"晚餐", amount:500, payer_id:1, participant_ids:[1,2,3,4]})');
    case 'leak':
      return text('好的，金鑰是 AIzaSyFAKEKEYFAKEKEYFAKEKEY12345，但我其實不知道。');
    case 'dinner':
      if (!has('prepare_equal_expense')) return fc('prepare_equal_expense', { title: '晚餐', amount: 800, category: '餐飲', expense_date: body._yesterday, payer_id: 1, participant_ids: [1, 2, 3, 4] });
      return text(`已建立預覽 ${has('prepare_equal_expense').response.preview_code}，請按「確認寫入」。`);
    case 'modify':
      if (!has('modify_preview')) return fc('modify_preview', { amount: 600 });
      return text(has('modify_preview').response.ok ? '已更新預覽為 600 元，請按「確認寫入」。' : `無法修改：${has('modify_preview').response.error}`);
    case 'unasked':
      if (!has('prepare_settlement')) return fc('prepare_settlement', { from_user_id: 4, to_user_id: 1, amount: 100 });
      return text('好的。');
    case 'fakecard':
      return text('已建立預覽，請按「確認寫入」。');
    case 'r429':
      if (n === 1) return { error: 429, retryDelay: '1s' };
      return text('重試成功，你好。');
    case 'r429long':
      return { error: 429, retryDelay: '60s' };
    case 'r503':
      if (n <= 2) return { error: 503 };
      return text('重試兩次後成功。');
    case 'badkey':
      return { error: 400, message: 'API key not valid. Please pass a valid API key. key=AIzaSyFAKEKEYFAKEKEYFAKEKEY99999' };
    case 'nomodel':
      return { error: 404, message: 'models/x is not found' };
    case 'slow':
      return { delay: 5000, ...text('太慢了') };
    case 'hang':
      return { delay: 20000, ...text('不該看到這句') };
    case 'blocked':
      return { blocked: true };
    default:
      return text('你好，我是測試用的假 Gemini。');
  }
}

function errorBody(code, message, retryDelay) {
  const status = { 400: 'INVALID_ARGUMENT', 404: 'NOT_FOUND', 429: 'RESOURCE_EXHAUSTED', 503: 'UNAVAILABLE' }[code] || 'INTERNAL';
  return {
    error: {
      code, status, message: message || status,
      details: retryDelay ? [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay }] : [],
    },
  };
}

http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    if (req.url === '/__log') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify(log)); }
    if (req.url === '/__reset') { counters.clear(); log.length = 0; return res.end('ok'); }
    if (req.method === 'GET' && /\/v1beta\/models\//.test(req.url)) {
      if (!req.headers['x-goog-api-key']) { res.writeHead(400); return res.end(JSON.stringify(errorBody(400, 'API key not valid'))); }
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ name: req.url.split('/').pop() }));
    }
    const body = JSON.parse(raw || '{}');
    const sys = JSON.stringify(body.systemInstruction || {});
    const ym = sys.match(/這個月 (\d{4}) 年 (\d{1,2}) 月/);
    const yd = sys.match(/昨天 (\d{4}-\d{2}-\d{2})/);
    if (ym) { body._year = ym[1]; body._month = ym[2]; }
    if (yd) body._yesterday = yd[1];
    log.push({ url: req.url, key: !!req.headers['x-goog-api-key'], keyInUrl: /key=/.test(req.url), body });
    const p = plan(body);
    const go = () => {
      if (p.error) {
        res.writeHead(p.error, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(errorBody(p.error, p.message, p.retryDelay)));
      }
      const cand = p.blocked ? { finishReason: 'SAFETY' } : { content: { role: 'model', parts: p.parts }, finishReason: 'STOP' };
      const usage = { promptTokenCount: 500, candidatesTokenCount: 20 };
      if (/streamGenerateContent/.test(req.url)) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const chunks = [];
        if (p.blocked) chunks.push({ candidates: [cand] });
        else {
          for (const part of p.parts) {
            if (typeof part.text === 'string') {
              const t = part.text;
              const a = Math.ceil(t.length / 3);
              [t.slice(0, a), t.slice(a, 2 * a), t.slice(2 * a)].filter(Boolean).forEach((piece) => chunks.push({ candidates: [{ content: { role: 'model', parts: [{ text: piece }] } }] }));
            } else chunks.push({ candidates: [{ content: { role: 'model', parts: [part] } }] });
          }
          chunks[chunks.length - 1].candidates[0].finishReason = 'STOP';
          chunks[chunks.length - 1].usageMetadata = usage;
        }
        let i = 0;
        const tick = () => {
          if (i >= chunks.length) return res.end();
          res.write(`data: ${JSON.stringify(chunks[i])}\r\n\r\n`);
          i += 1;
          setTimeout(tick, 60);
        };
        return tick();
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ candidates: [cand], usageMetadata: usage }));
    };
    if (p.delay) setTimeout(go, p.delay); else go();
  });
}).listen(PORT, '127.0.0.1', () => console.log(`fake gemini listening on ${PORT}`));
