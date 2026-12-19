(() => {
  const ai = { conv: null, groupId: null, mode: 'off', missing: [], busy: false, cards: new Map() };
  const TOOL_NAMES = {
    get_group_members: '成員名單', get_group_balances: '成員餘額', get_expenses: '支出紀錄',
    get_settlement_suggestions: '還款建議', get_monthly_report: '月報表',
    prepare_equal_expense: '建立均分預覽', prepare_custom_expense: '建立自訂分攤預覽', prepare_settlement: '建立還款預覽',
  };
  const QUICK = ['目前誰欠最多錢？', '現在大家應該怎麼還錢？', '幫我分析這個月的支出', '所有人都結清了嗎？'];

  const panel = $('#aiPanel');
  const msgs = $('#aiMsgs');
  const input = $('#aiInput');
  const send = $('#aiSend');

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
    if (open && !narrow()) { input.focus(); scroll(); }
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
    const stick = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 24;
    input.style.height = 'auto';
    const h = Math.min(input.scrollHeight, 160);
    input.style.height = `${Math.max(30, h)}px`;
    input.style.overflowY = input.scrollHeight > 160 ? 'auto' : 'hidden';
    if (stick) scroll();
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

  function scroll() { msgs.scrollTop = msgs.scrollHeight; }

  function addMsg(role, html, extra = '') {
    const div = document.createElement('div');
    div.className = `ai-msg ${role}`;
    div.innerHTML = `<div class="bubble">${html}</div>${extra}`;
    msgs.appendChild(div);
    scroll();
    return div;
  }

  function welcome() {
    msgs.innerHTML = '';
    const g = state.groups.find((x) => x.group_id === state.groupId);
    if (ai.mode === 'off') {
      const need = ai.missing && ai.missing.length ? ai.missing.map((k) => `<code>${esc(k)}</code>`).join('、') : '<code>AI_PROVIDER</code>';
      addMsg('sys', `<p><b>AI 助手尚未設定。</b></p><p>在 <code>web/.env</code> 設定 ${need} 後重新啟動 <code>npm start</code>。可選 Gemini（免費 API）、Ollama（本機模型）或 Claude。左邊原本的記帳功能都能照常使用。</p>`);
      return;
    }
    addMsg('ai', `<p>你好，我可以幫${g ? `「${esc(g.group_name)}」` : '這個群組'}記帳、查欠款、記錄還款和分析月報表。</p><p>要寫入資料庫的操作，我只會先建立預覽，你按「確認」才會真的寫入。</p>`);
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
    return `<div class="pv-card" data-op="${op.id}">
      <div class="pv-head"><span>${esc(p.kind)}預覽</span><small class="pv-state">尚未寫入，10 分鐘內有效</small></div>
      ${rows}
      <div class="pv-actions">
        <button type="button" class="ghost small" data-act="cancel">取消</button>
        <button type="button" class="ghost small" data-act="edit">修改</button>
        <button type="button" class="primary small" data-act="confirm">確認寫入</button>
      </div>
    </div>`;
  }

  function setCard(id, cls, text) {
    const el = msgs.querySelector(`.pv-card[data-op="${id}"]`);
    if (!el) return;
    el.className = `pv-card ${cls}`;
    el.querySelector('.pv-state').textContent = text;
    if (cls !== 'busy') el.querySelectorAll('.pv-actions button').forEach((b) => b.remove());
  }

  function attachCard(op) {
    ai.cards.set(op.id, op);
    const el = msgs.querySelector(`.pv-card[data-op="${op.id}"]`);
    el.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => act(op, b.dataset.act, el)));
  }

  async function act(op, what, el) {
    el.querySelectorAll('.pv-actions button').forEach((b) => (b.disabled = true));
    if (what === 'confirm') {
      setCard(op.id, 'busy', '寫入資料庫中…');
      const res = await fetch(`/api/ai/pending/${op.id}/confirm`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group_id: state.groupId }),
      });
      const r = await res.json().catch(() => ({ error: '伺服器沒有回應' }));
      if (res.ok) {
        if (r.sql) logSql(`[AI 確認] ${r.sql}`);
        const id = op.type === 'settlement' ? r.op.result.new_settlement_id : r.op.result.new_expense_id;
        setCard(op.id, 'done', r.already ? `已經寫入過了（編號 ${id}），沒有重複記帳` : `已寫入資料庫（編號 ${id}）`);
        addMsg('sys', `<p>✓ ${esc(op.preview.kind)}已寫入資料庫，編號 ${id}。左邊的餘額與紀錄已更新。</p>`);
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
    });
    const r = await res.json().catch(() => ({}));
    setCard(op.id, 'cancelled', res.ok ? '已取消，沒有寫入資料庫' : (r.error || '無法取消'));
    if (what === 'edit') {
      input.value = '修改剛剛那筆：';
      autoGrow();
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }

  async function submit(text) {
    const message = String(text || '').trim();
    if (!message || ai.busy || !state.groupId || ai.mode === 'off') return;
    ai.busy = true;
    send.disabled = true;
    addMsg('user', `<p>${esc(message).replace(/\n/g, '<br>')}</p>`);
    input.value = '';
    autoGrow();
    const wait = addMsg('ai thinking', '<span class="dots"><i></i><i></i><i></i></span>AI 處理中');
    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conv_id: ai.conv, group_id: state.groupId, me_id: Number($('#aiMe').value) || null, message }),
      });
      const r = await res.json().catch(() => ({ error: '伺服器沒有回應，請確認 npm start 還在執行' }));
      wait.remove();
      if (r.conv_id) ai.conv = r.conv_id;
      (r.sql || []).forEach((s) => logSql(`[AI] ${s}`));
      if (!res.ok || r.error) {
        addMsg('ai error', `<p>${esc(r.error || '發生錯誤')}</p>`);
      } else {
        const used = [...new Set(r.tools || [])].map((t) => TOOL_NAMES[t] || t);
        const trace = used.length ? `<div class="ai-trace">查詢資料庫：${used.map(esc).join('、')}</div>` : '';
        const cards = (r.pending || []).map(cardHtml).join('');
        addMsg('ai', md(r.reply), trace + cards);
        (r.pending || []).forEach(attachCard);
        if (r.ui && r.ui.showReport) showReport(r.ui.showReport);
      }
    } catch (err) {
      wait.remove();
      addMsg('ai error', `<p>連線失敗：${esc(err.message)}</p>`);
    } finally {
      ai.busy = false;
      send.disabled = false;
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

  $('#aiForm').addEventListener('submit', (e) => { e.preventDefault(); submit(input.value); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(input.value); }
  });

  async function resetConversation(notice) {
    if (ai.conv) {
      await fetch('/api/ai/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conv_id: ai.conv }) }).catch(() => { });
    }
    ai.conv = null;
    ai.cards.clear();
    welcome();
    if (notice) addMsg('sys', `<p>${notice}</p>`);
  }

  $('#aiClear').addEventListener('click', () => resetConversation('對話已清除，未確認的操作都已失效。'));

  hooks.groupChanged.push(() => {
    const g = state.groups.find((x) => x.group_id === state.groupId);
    $('#aiGroup').textContent = g ? g.group_name : '未選擇群組';
    $('#aiGroup').title = g ? `目前群組：${g.group_name}` : '';
    renderMe();
    renderQuick();
    if (ai.groupId !== state.groupId) {
      const had = ai.groupId !== null;
      ai.groupId = state.groupId;
      resetConversation(had && g ? `已切換到「${esc(g.group_name)}」，AI 對話重新開始，前一個群組未確認的操作都已失效。` : '');
    }
  });

  fetch('/api/ai/status').then((r) => r.json()).then((s) => {
    ai.mode = s.mode;
    ai.missing = s.missing || [];
    const badge = $('#aiMode');
    const NAMES = { claude: 'Claude', gemini: 'Gemini', ollama: 'Ollama' };
    badge.className = `ai-mode ${s.mode}`;
    badge.textContent = NAMES[s.mode] ? `${NAMES[s.mode]}・${s.model}` : s.mode === 'mock' ? '模擬模式（非真實 AI）' : '尚未設定';
    badge.title = NAMES[s.mode] ? `${s.label}：${s.model}` : s.mode === 'mock' ? '用固定規則解析指令，不是真實 AI 模型' : (s.error || 'web/.env 尚未設定 AI 供應商');
    const off = s.mode === 'off';
    input.disabled = off;
    send.disabled = off;
    input.placeholder = off ? '設定 AI 供應商後才能使用' : '例如：王小明付了 1200 元電費，大家平分';
    welcome();
    renderQuick();
  }).catch(() => { $('#aiMode').textContent = '無法取得狀態'; });

  setSqlHeight();
})();
