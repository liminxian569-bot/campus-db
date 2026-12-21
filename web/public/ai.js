(() => {
  const ai = { conv: null, groupId: null, provider: null, providers: [], busy: null, cards: new Map(), usage: null };
  const STAGES = {
    understand: '正在理解需求', query: '正在查詢資料庫', analyze: '正在分析帳務', preview: '正在建立記帳預覽', verify: '正在核對金額',
  };
  const TOOL_NAMES = {
    get_group_members: '成員名單', get_group_balances: '成員餘額', get_expenses: '支出紀錄',
    get_settlement_suggestions: '還款建議', get_monthly_report: '月報表',
  };
  const QUICK = ['目前誰欠最多錢？', '現在大家應該怎麼還錢？', '幫我分析這個月的支出', '所有人都結清了嗎？'];

  const panel = $('#aiPanel');
  const msgs = $('#aiMsgs');
  const input = $('#aiInput');
  const send = $('#aiSend');

  const newMsgBtn = $('#aiNewMsg');
  function nearBottom() { return msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 60; }
  function scroll(force) {
    if (force || nearBottom()) { msgs.scrollTop = msgs.scrollHeight; newMsgBtn.hidden = true; }
    else { newMsgBtn.style.bottom = `${panel.querySelector('.ai-bottom').offsetHeight + 8}px`; newMsgBtn.hidden = false; }
  }
  msgs.addEventListener('scroll', () => { if (nearBottom()) newMsgBtn.hidden = true; }, { passive: true });
  newMsgBtn.addEventListener('click', () => scroll(true));

  function setSqlHeight() {
    const sqlPanel = $('#sqlPanel');
    const h = Math.max(0, window.innerHeight - sqlPanel.getBoundingClientRect().top);
    document.documentElement.style.setProperty('--sqlh', `${Math.round(h)}px`);
  }
  window.addEventListener('resize', setSqlHeight);
  $('#sqlPanel').addEventListener('transitionend', setSqlHeight);
  $('#sqlToggle').addEventListener('click', () => setTimeout(setSqlHeight, 320));

  const narrow = () => window.matchMedia('(max-width: 1100px)').matches;
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { } },
  };

  function setOpen(open) {
    document.body.classList.toggle('ai-open', open);
    document.body.classList.toggle('ai-collapsed', !open);
    $('#aiFab').setAttribute('aria-expanded', String(open));
    $('#aiRail').setAttribute('aria-expanded', String(open));
    store.set('aiOpen', open ? '1' : '0');
    if (open && !narrow()) { input.focus(); scroll(true); }
  }
  $('#aiCollapse').addEventListener('click', () => setOpen(false));
  $('#aiFab').addEventListener('click', () => setOpen(true));
  $('#aiRail').addEventListener('click', () => setOpen(true));
  setOpen(narrow() ? false : store.get('aiOpen') !== '0');

  const DEFAULT_W = 420;
  const MIN_W = 340;
  const maxW = () => Math.max(MIN_W, Math.min(720, Math.round(window.innerWidth * 0.45)));
  const clampW = (w) => Math.round(Math.min(maxW(), Math.max(MIN_W, w)));
  function setWidth(w, save) {
    const v = clampW(w);
    panel.style.setProperty('--aiw', `${v}px`);
    $('#aiResize').setAttribute('aria-valuenow', String(v));
    if (save) store.set('aiWidth', String(v));
    return v;
  }
  setWidth(Number(store.get('aiWidth')) || DEFAULT_W, false);
  window.addEventListener('resize', () => setWidth(parseFloat(getComputedStyle(panel).getPropertyValue('--aiw')) || DEFAULT_W, false));

  const handle = $('#aiResize');
  handle.setAttribute('aria-valuemin', String(MIN_W));
  handle.addEventListener('pointerdown', (e) => {
    if (narrow() || e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = panel.getBoundingClientRect().width;
    document.body.classList.add('ai-resizing');
    const move = (ev) => setWidth(startW + (startX - ev.clientX), false);
    const up = (ev) => {
      setWidth(startW + (startX - ev.clientX), true);
      document.body.classList.remove('ai-resizing');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
  handle.addEventListener('dblclick', () => setWidth(DEFAULT_W, true));
  handle.addEventListener('keydown', (e) => {
    const cur = panel.getBoundingClientRect().width;
    if (e.key === 'ArrowLeft') { e.preventDefault(); setWidth(cur + 20, true); }
    if (e.key === 'ArrowRight') { e.preventDefault(); setWidth(cur - 20, true); }
    if (e.key === 'Home') { e.preventDefault(); setWidth(DEFAULT_W, true); }
  });

  const bottom = panel.querySelector('.ai-bottom');
  const quick = $('#aiQuick');
  const quickToggle = $('#aiQuickToggle');
  function setQuick(show) {
    bottom.classList.toggle('quick-hidden', !show);
    quickToggle.setAttribute('aria-expanded', String(show));
    quickToggle.title = show ? '收合快捷指令' : '展開快捷指令';
    store.set('aiQuick', show ? '1' : '0');
  }
  quickToggle.addEventListener('click', () => setQuick(bottom.classList.contains('quick-hidden')));
  setQuick(store.get('aiQuick') !== '0');
  const quickEdge = () => quick.classList.toggle('at-end', quick.scrollLeft + quick.clientWidth >= quick.scrollWidth - 4);
  quick.addEventListener('scroll', quickEdge, { passive: true });
  quick.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && quick.scrollWidth > quick.clientWidth) { e.preventDefault(); quick.scrollLeft += e.deltaY; }
  }, { passive: false });

  function autoGrow() {
    const stick = nearBottom();
    input.style.height = 'auto';
    const h = Math.min(input.scrollHeight, 160);
    input.style.height = `${Math.max(30, h)}px`;
    input.style.overflowY = input.scrollHeight > 160 ? 'auto' : 'hidden';
    if (stick) scroll(true);
  }
  input.addEventListener('input', autoGrow);

  function md(text) {
    const lines = esc(text).split('\n');
    const out = [];
    for (let i = 0; i < lines.length; i += 1) {
      const l = lines[i];
      if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
        const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        const head = cells(l);
        const align = cells(lines[i + 1]).map((c) => (/:$/.test(c) ? 'num' : ''));
        i += 2;
        const body = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { body.push(cells(lines[i])); i += 1; }
        i -= 1;
        out.push(`<table class="ai-table"><thead><tr>${head.map((h, k) => `<th class="${align[k]}">${h}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c, k) => `<td class="${align[k]}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
        continue;
      }
      if (/^\s*([-*]|\d+\.)\s+/.test(l)) {
        const ordered = /^\s*\d+\./.test(l);
        const items = [];
        while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, '')); i += 1; }
        i -= 1;
        out.push(`<${ordered ? 'ol' : 'ul'}>${items.map((x) => `<li>${x}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
        continue;
      }
      out.push(l.trim() ? `<p>${l}</p>` : '');
    }
    return out.join('').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  }


  function addMsg(role, html, extra = '', force = false) {
    const stick = force || nearBottom();
    const div = document.createElement('div');
    div.className = `ai-msg ${role}`;
    div.innerHTML = `<div class="bubble">${html}</div>${extra}`;
    msgs.appendChild(div);
    scroll(stick);
    return div;
  }

  const current = () => ai.providers.find((p) => p.id === ai.provider) || null;

  function welcome() {
    msgs.innerHTML = '';
    const g = state.groups.find((x) => x.group_id === state.groupId);
    if (!current()) {
      addMsg('sys', '<p><b>AI 助手尚未設定。</b></p><p>在 <code>web/.env</code> 設定 <code>AI_PROVIDER</code>（gemini、ollama、anthropic）後重新啟動，或從上方模型選單改用模擬模式。左邊原本的記帳功能都能照常使用。</p>');
      return;
    }
    addMsg('ai', `<p>你好，我可以幫${g ? `「${esc(g.group_name)}」` : '這個群組'}記帳、查欠款、記錄還款和分析月報表，也能修改還沒確認的預覽。</p><p>寫入資料庫前一定會先給你預覽，按「確認寫入」才會真的寫入。</p>`);
  }

  function renderQuick() {
    const first = state.members[0] ? state.members[0].user_name : '王小明';
    quick.innerHTML = QUICK.map((q) => `<button type="button" class="chip" data-send="${esc(q)}">${esc(q)}</button>`).join('') +
      `<button type="button" class="chip outline" data-fill="${esc(`${first}付了 500 元晚餐，大家平分`)}">記一筆支出…</button>`;
    quick.querySelectorAll('[data-send]').forEach((b) => b.addEventListener('click', () => submit(b.dataset.send)));
    quick.querySelectorAll('[data-fill]').forEach((b) => b.addEventListener('click', () => { input.value = b.dataset.fill; autoGrow(); input.focus(); }));
    requestAnimationFrame(quickEdge);
  }

  function renderMe() {
    const sel = $('#aiMe');
    const cur = sel.value;
    sel.innerHTML = '<option value="">未設定</option>' + state.members.map((m) => `<option value="${m.user_id}">${esc(m.user_name)}</option>`).join('');
    if (state.members.some((m) => String(m.user_id) === cur)) sel.value = cur;
  }

  function cardHtml(op) {
    const p = op.preview;
    const rows = p.kind === '還款紀錄'
      ? `<div class="pv-flow"><b>${esc(p.from)}</b><span>還給</span><b>${esc(p.to)}</b><strong>${money(p.amount)}</strong></div>
         <dl><dt>還款後</dt><dd>${esc(p.from)} ${p.from_after > 0 ? '+' : ''}${money(p.from_after)}，${esc(p.to)} ${p.to_after > 0 ? '+' : ''}${money(p.to_after)}</dd></dl>`
      : `<dl>
           <dt>項目</dt><dd>${esc(p.title)}<span class="cat">${esc(p.category)}</span></dd>
           <dt>金額</dt><dd class="num-l">${money(p.amount)} 元</dd>
           <dt>日期</dt><dd>${esc(p.date)}</dd>
           <dt>付款人</dt><dd>${esc(p.payer)}</dd>
         </dl>
         <div class="pv-shares">${p.shares.map((s) => `<span class="share-chip">${esc(s.name)}<b>${money(s.amount)}</b></span>`).join('')}</div>`;
    const ver = op.version > 1 ? `・第 ${op.version} 版` : '';
    return `<div class="pv-card" data-op="${esc(op.id)}">
      <div class="pv-head"><span><em class="pv-code">${esc(op.code || '')}${ver}</em>${esc(p.kind)}預覽</span><small class="pv-state">尚未寫入・10 分鐘內有效</small></div>
      ${rows}
      <div class="pv-actions">
        <button type="button" class="ghost small" data-act="cancel">取消</button>
        <button type="button" class="ghost small" data-act="edit">修改</button>
        <button type="button" class="primary small" data-act="confirm">確認寫入</button>
      </div>
    </div>`;
  }

  function setCard(id, cls, text) {
    const el = msgs.querySelector(`.pv-card[data-op="${CSS.escape(id)}"]`);
    if (!el) return;
    el.className = `pv-card ${cls}`;
    el.querySelector('.pv-state').textContent = text;
    if (cls !== 'busy') el.querySelectorAll('.pv-actions button').forEach((b) => b.remove());
  }

  function attachCard(op) {
    ai.cards.set(op.id, op);
    const el = msgs.querySelector(`.pv-card[data-op="${CSS.escape(op.id)}"]`);
    el.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => act(op, b.dataset.act, el)));
  }

  async function act(op, what, el) {
    el.querySelectorAll('.pv-actions button').forEach((b) => (b.disabled = true));
    if (what === 'confirm') {
      setCard(op.id, 'busy', '寫入資料庫中…');
      const res = await fetch(`/api/ai/pending/${op.id}/confirm`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group_id: state.groupId }),
      }).catch(() => null);
      const r = res ? await res.json().catch(() => ({ error: '伺服器沒有回應' })) : { error: '連線失敗，沒有寫入' };
      if (res && res.ok) {
        if (r.sql) logSql(`[AI 確認] ${r.sql}`);
        const id = op.type === 'settlement' ? r.op.result.new_settlement_id : r.op.result.new_expense_id;
        setCard(op.id, 'done', r.already ? `已經寫入過了（編號 ${id}），沒有重複記帳` : `已寫入資料庫（編號 ${id}）`);
        addMsg('sys', `<p>✓ ${esc(op.code || '')} ${esc(op.preview.kind)}已寫入資料庫，編號 ${id}。左邊的餘額與紀錄已更新。</p>`);
        toast(`AI 助手：${op.preview.kind}已寫入資料庫`);
        await refreshAll();
      } else {
        if (r.sql) logSql(`[AI 確認] ${r.sql}`, r.error, true);
        setCard(op.id, 'failed', `沒有寫入：${r.error}`);
        addMsg('sys', `<p>✕ 沒有寫入資料庫：${esc(r.error)}</p>`);
      }
      return;
    }
    const res = await fetch(`/api/ai/pending/${op.id}/cancel`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group_id: state.groupId }),
    }).catch(() => null);
    const r = res ? await res.json().catch(() => ({})) : {};
    setCard(op.id, 'cancelled', res && res.ok ? '已取消，沒有寫入資料庫' : (r.error || '無法取消'));
    if (what === 'edit') {
      input.value = `${op.code || '剛剛那筆'} 改成：`;
      autoGrow();
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }

  function setBusy(on) {
    send.classList.toggle('stop', !!on);
    send.setAttribute('aria-label', on ? '停止' : '傳送');
    send.title = on ? '停止這次回覆' : '傳送';
    send.innerHTML = on
      ? '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="6" y="6" width="8" height="8" rx="1.5"/></svg>'
      : '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 16V4M5 9l5-5 5 5"/></svg>';
    $('#aiModel').disabled = !!on;
  }

  function stop() {
    if (!ai.busy) return;
    ai.busy.ctrl.abort();
    if (ai.conv) fetch('/api/ai/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conv_id: ai.conv, request_id: ai.busy.requestId }) }).catch(() => { });
  }

  function sourcesHtml(r) {
    const list = r.sources || [];
    if (r.verified === 'fallback') return `<div class="ai-trace warn">AI 回答無法驗證，已改由系統直接整理資料庫結果${list.length ? `・來源：${list.map((s) => esc(s.label)).join('、')}` : ''}</div>`;
    if (!list.length) return '';
    return `<div class="ai-trace">資料來源：${list.map((s) => esc(s.label)).join('、')}</div>`;
  }

  function failMsg(text, message, retry = true) {
    const div = addMsg('ai error', `<p>${esc(text)}</p>`, retry ? '<div class="ai-retry"><button type="button" class="ghost small">重試</button></div>' : '');
    if (retry) div.querySelector('.ai-retry button').addEventListener('click', (e) => { e.target.closest('.ai-retry').remove(); submit(message, true); });
  }

  function showUsage() {
    const u = ai.usage;
    const el = $('#aiUsage');
    if (!u || !el) return;
    if (u.source === 'api') {
      el.textContent = `本對話累計 ${(u.input + u.output).toLocaleString()} tokens`;
      el.title = `模型 API 回報的實際用量（不是估算），${u.calls} 次請求：輸入 ${u.input.toLocaleString()}（其中快取 ${(u.cached || 0).toLocaleString()}）、輸出 ${u.output.toLocaleString()}。上一則問題用了 ${(u.turn.input + u.turn.output).toLocaleString()} tokens（${u.turn.calls} 次請求）。`;
    } else {
      el.textContent = '模擬模式不使用 tokens';
      el.title = '';
    }
  }

  function handleFinal(r, wait) {
    wait.remove();
    if (r.conv_id) ai.conv = r.conv_id;
    (r.sql || []).forEach((s) => logSql(`[AI] ${s}`));
    (r.superseded || []).forEach((id) => setCard(id, 'cancelled', '已被修改後的新版本取代'));
    (r.cancelled || []).forEach((id) => setCard(id, 'cancelled', '已取消，沒有寫入資料庫'));
    if (r.usage) { ai.usage = r.usage; showUsage(); }
    const cards = (r.pending || []).map(cardHtml).join('');
    addMsg('ai', md(r.reply), sourcesHtml(r) + cards);
    (r.pending || []).forEach(attachCard);
    if (r.ui && r.ui.showReport) showReport(r.ui.showReport);
  }

  async function submit(text, isRetry = false) {
    const message = String(text || '').trim();
    if (!message || ai.busy || !state.groupId || !current()) return;
    const ctrl = new AbortController();
    const requestId = crypto.randomUUID();
    ai.busy = { ctrl, message, requestId };
    setBusy(true);
    if (!isRetry) addMsg('user', `<p>${esc(message).replace(/\n/g, '<br>')}</p>`, '', true);
    if (!isRetry) { input.value = ''; autoGrow(); }
    const wait = addMsg('ai thinking', '<div class="ai-stage"><span class="dots"><i></i><i></i><i></i></span><span class="st">正在送出</span></div><div class="ai-draft" hidden></div>', '', true);
    const st = wait.querySelector('.st');
    const draft = wait.querySelector('.ai-draft');
    let done = false;
    const onEvent = (event, d) => {
      if (event === 'start' && d.conv_id) ai.conv = d.conv_id;
      if (event === 'stage') {
        if (d.stage === 'retry') st.textContent = `AI 服務暫時忙碌，${d.wait} 秒後自動重試（第 ${d.attempt} 次）`;
        else st.textContent = d.stage === 'query' && TOOL_NAMES[d.tool] ? `正在查詢資料庫：${TOOL_NAMES[d.tool]}` : (STAGES[d.stage] || st.textContent);
      }
      if (event === 'delta') { draft.hidden = false; draft.textContent += d.text; scroll(); }
      if (event === 'delta_reset') { draft.textContent = ''; draft.hidden = true; }
      if (event === 'final') { done = true; handleFinal(d, wait); }
      if (event === 'error') {
        done = true;
        wait.remove();
        if (d.conv_id) ai.conv = d.conv_id;
        (d.sql || []).forEach((s) => logSql(`[AI] ${s}`));
        if (d.aborted) failMsg('已停止這次回覆，沒有寫入任何資料。', message);
        else failMsg(d.error || '發生錯誤', message, d.retryable !== false && d.code !== 409);
      }
    };
    try {
      const res = await fetch('/api/ai/chat/stream', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctrl.signal,
        body: JSON.stringify({
          conv_id: ai.conv, group_id: state.groupId, me_id: Number($('#aiMe').value) || null,
          message, provider: ai.provider, request_id: requestId,
        }),
      });
      if (!res.ok || !res.body) {
        const r = await res.json().catch(() => ({ error: '伺服器沒有回應，請確認 npm start 還在執行' }));
        onEvent('error', r);
      } else {
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done: end } = await reader.read();
          if (end) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const ev = (block.match(/^event: (.+)$/m) || [])[1];
            const data = (block.match(/^data: (.+)$/m) || [])[1];
            if (ev && data) onEvent(ev, JSON.parse(data));
          }
        }
        if (!done) onEvent('error', { error: '連線中斷，沒有收到完整回覆', retryable: true });
      }
    } catch (err) {
      if (!done) onEvent('error', ctrl.signal.aborted ? { aborted: true } : { error: `連線失敗：${err.message}`, retryable: true });
    } finally {
      ai.busy = null;
      setBusy(false);
      scroll();
    }
  }

  function showReport({ year, month }) {
    const ys = $('#yearSelect');
    if (![...ys.options].some((o) => Number(o.value) === year)) ys.insertAdjacentHTML('beforeend', `<option value="${year}">${year} 年</option>`);
    ys.value = String(year);
    $('#monthSelect').value = String(month);
    switchTab('report');
  }

  $('#aiForm').addEventListener('submit', (e) => { e.preventDefault(); if (ai.busy) stop(); else submit(input.value); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!ai.busy) submit(input.value); }
    if (e.key === 'Escape' && ai.busy) stop();
  });

  async function resetConversation(notice) {
    stop();
    if (ai.conv) {
      await fetch('/api/ai/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conv_id: ai.conv }) }).catch(() => { });
    }
    ai.conv = null;
    ai.cards.clear();
    ai.usage = null;
    $('#aiUsage').textContent = '';
    welcome();
    if (notice) addMsg('sys', `<p>${notice}</p>`);
  }

  $('#aiClear').addEventListener('click', () => resetConversation('對話已清除，未確認的預覽都已失效。'));

  hooks.groupChanged.push(() => {
    const g = state.groups.find((x) => x.group_id === state.groupId);
    $('#aiGroup').textContent = g ? g.group_name : '未選擇群組';
    $('#aiGroup').title = g ? `目前群組：${g.group_name}` : '';
    renderMe();
    renderQuick();
    if (ai.groupId !== state.groupId) {
      const had = ai.groupId !== null;
      ai.groupId = state.groupId;
      resetConversation(had && g ? `已切換到「${esc(g.group_name)}」，AI 對話重新開始，前一個群組未確認的預覽都已失效。` : '');
    }
  });

  const modelBtn = $('#aiModel');
  const menu = $('#aiModelMenu');
  function renderBadge() {
    const p = current();
    modelBtn.className = `ai-mode ${p ? (p.mock ? 'mock' : 'live') : 'off'}`;
    $('#aiModelName').textContent = p ? (p.mock ? '模擬模式' : `${p.label}・${p.model}`) : '尚未設定';
    modelBtn.title = p ? (p.mock ? '模擬模式：用固定規則解析指令，不是真實 AI' : `目前模型：${p.label} ${p.model}`) : '尚未設定 AI 模型';
    const off = !p;
    input.disabled = off;
    send.disabled = off;
    input.placeholder = off ? '請先設定或選擇 AI 模型' : '例如：王小明付了 1200 元電費，大家平分';
  }
  function renderMenu() {
    menu.innerHTML = `<div class="mm-title">選擇模型<small>只會影響這個對話</small></div>${ai.providers.map((p) => `
      <button type="button" class="mm-item${p.id === ai.provider ? ' on' : ''}" data-id="${p.id}" role="menuitemradio" aria-checked="${p.id === ai.provider}" ${p.configured ? '' : 'disabled'}>
        <span class="mm-name">${esc(p.mock ? '模擬模式' : p.label)}<small>${esc(p.configured ? (p.mock ? '固定規則，非真實 AI' : p.model) : `尚未啟用・缺少 ${p.missing.join('、')}`)}</small></span>
        <span class="mm-state" data-state="${p.id}">${p.id === ai.provider ? '使用中' : ''}</span>
      </button>`).join('')}
      <div class="mm-foot"><button type="button" class="mm-check">檢查連線</button><span id="aiUsage"></span></div>`;
    menu.querySelectorAll('.mm-item').forEach((b) => b.addEventListener('click', () => choose(b.dataset.id)));
    menu.querySelector('.mm-check').addEventListener('click', checkConn);
    showUsage();
  }
  async function checkConn() {
    const p = current();
    if (!p) return;
    const el = menu.querySelector(`[data-state="${p.id}"]`);
    el.textContent = '檢查中…';
    const r = await fetch(`/api/ai/providers/${p.id}/check`, { method: 'POST' }).then((x) => x.json()).catch(() => ({ ok: false, message: '伺服器沒有回應' }));
    el.textContent = r.ok ? '✓ 已連線' : '✕ 無法連線';
    el.title = r.message;
    el.className = `mm-state ${r.ok ? 'ok' : 'bad'}`;
    if (!r.ok) addMsg('sys', `<p>${esc(p.label)}：${esc(r.message)}</p>`);
  }
  function choose(id) {
    if (ai.busy || id === ai.provider) { menu.hidden = true; return; }
    const p = ai.providers.find((x) => x.id === id);
    if (!p || !p.configured) return;
    const had = !!ai.provider;
    ai.provider = id;
    store.set('aiProvider', id);
    renderBadge();
    renderMenu();
    menu.hidden = true;
    modelBtn.setAttribute('aria-expanded', 'false');
    if (had) addMsg('sys', `<p>已切換到 ${esc(p.mock ? '模擬模式（非真實 AI）' : `${p.label}・${p.model}`)}。對話內容與尚未確認的預覽都保留。</p>`);
    else welcome();
  }
  modelBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
    modelBtn.setAttribute('aria-expanded', String(!menu.hidden));
  });
  document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target)) { menu.hidden = true; modelBtn.setAttribute('aria-expanded', 'false'); } });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { menu.hidden = true; modelBtn.focus(); } });

  fetch('/api/ai/providers').then((r) => r.json()).then((s) => {
    ai.providers = s.providers || [];
    const saved = store.get('aiProvider');
    const ok = (id) => ai.providers.some((p) => p.id === id && p.configured);
    ai.provider = ok(saved) ? saved : ok(s.default) ? s.default : null;
    renderBadge();
    renderMenu();
    welcome();
    renderQuick();
  }).catch(() => { $('#aiModelName').textContent = '無法取得狀態'; });

  setSqlHeight();
})();
