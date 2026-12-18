// 校園分帳簿 前端
// 所有資料都向後端 API 要；後端再去查 SQL Server 的 View 或執行預存程序

const state = { groups: [], groupId: null, members: [] };
// 其他模組（掃發票）可以掛上的事件
const hooks = { groupChanged: [], tabShown: [], refreshed: [] };
const $ = (sel) => document.querySelector(sel);
const money = (n) => Number(n).toLocaleString('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PLUS = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1v12M1 7h12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const ARROW = '<svg viewBox="0 0 34 12" aria-hidden="true"><path d="M1 6h30M26 1l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// ---------- 和後端溝通 ----------
async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const json = await res.json().catch(() => ({ error: '伺服器沒有回應，請確認 npm start 還在執行' }));
  if (!res.ok) {
    logSql(json.sql || `${options.method || 'GET'} ${url}`, json.error, true);
    throw new Error(json.error);
  }
  if (json.sql) logSql(json.sql);
  return json.data;
}

function logSql(text, error, isErr = false) {
  const li = document.createElement('li');
  const time = new Date().toLocaleTimeString('zh-TW', { hour12: false });
  li.innerHTML = `<span class="t">${time}</span>` +
    (isErr ? `<span class="err">✕ ${esc(text)}　→ 資料庫拒絕並 ROLLBACK：${esc(error)}</span>` : `<span class="ok">✓</span>${esc(text)}`);
  const ul = $('#sqlLog');
  ul.prepend(li);
  while (ul.children.length > 40) ul.lastChild.remove();
}

function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = 'toast'), 3400);
}

$('#sqlToggle').addEventListener('click', () => {
  const panel = $('#sqlPanel');
  const closed = panel.classList.toggle('closed');
  $('#sqlToggle').setAttribute('aria-expanded', String(!closed));
  document.body.style.paddingBottom = closed ? '80px' : '';
});

// ---------- 群組 ----------
async function loadGroups(selectId) {
  state.groups = await api('/api/groups');
  $('#groupBar').innerHTML = state.groups.map((g) =>
    `<button class="group-tab" data-id="${g.group_id}" data-type="${esc(g.group_type)}">
       <b>${esc(g.group_name)}</b><span>${esc(g.group_type)}，${g.member_count} 人</span></button>`).join('') +
    `<button class="group-tab add" id="addGroupBtn">${PLUS}新增群組</button>`;
  $('#groupBar').querySelectorAll('.group-tab[data-id]').forEach((b) =>
    b.addEventListener('click', () => selectGroup(Number(b.dataset.id))));
  $('#addGroupBtn').addEventListener('click', openGroupDialog);

  if (!state.groups.length) { showNoGroups(); return; }
  const id = state.groups.some((g) => g.group_id === selectId) ? selectId : state.groups[0].group_id;
  await selectGroup(id);
}

function showNoGroups() {
  state.groupId = null;
  state.members = [];
  document.body.dataset.type = '宿舍';
  switchTab('overview');
  $('#checkBadge').className = 'check-badge';
  $('#checkBadge').textContent = '還沒有任何群組';
  $('#balanceBoard').innerHTML = `<div class="empty-state"><b>還沒有任何群組</b>
    先建立一個宿舍、社團或班級群組，再把成員加進來。
    <div><button class="primary" type="button" onclick="openGroupDialog()">新增群組</button></div></div>`;
  $('#expenseRows').innerHTML = '<tr><td colspan="6" class="empty">建立群組後，就可以開始記帳。</td></tr>';
}

async function selectGroup(id) {
  state.groupId = id;
  const g = state.groups.find((x) => x.group_id === id);
  document.body.dataset.type = g ? g.group_type : '';
  document.querySelectorAll('.group-tab[data-id]').forEach((b) => b.classList.toggle('active', Number(b.dataset.id) === id));
  state.members = await api(`/api/groups/${id}/members`);
  fillMemberSelects();
  renderShareList();
  renderMembers();
  hooks.groupChanged.forEach((fn) => fn());
  await refreshAll();
}

async function refreshAll() {
  if (!state.groupId) return;
  await Promise.all([loadBalances(), loadExpenses(), loadCheck(), loadSettlements(), loadSuggestions()]);
  hooks.refreshed.forEach((fn) => fn());
  if ($('#tab-report').classList.contains('active')) loadReport();
}

// ---------- 帳目驗證 ----------
async function loadCheck() {
  const c = await api(`/api/groups/${state.groupId}/check`);
  const ok = Number(c.balance_sum) === 0 && c.problem_count === 0;
  const badge = $('#checkBadge');
  badge.className = 'check-badge ' + (ok ? 'ok' : 'bad');
  badge.textContent = ok
    ? '帳目平衡，所有人的餘額加總為 0'
    : `帳目異常：餘額加總 ${money(c.balance_sum)}，有 ${c.problem_count} 筆支出對不上`;
  state.balanceSum = c.balance_sum;
  const sumEl = $('#boardSum');
  if (sumEl) sumEl.textContent = money(c.balance_sum);
}

// ---------- 總覽：平衡秤 ----------
async function loadBalances() {
  const rows = await api(`/api/groups/${state.groupId}/balances`);
  if (!rows.length) {
    $('#balanceBoard').innerHTML = `<div class="empty-state"><b>這個群組還沒有成員</b>
      先把室友、社員或同學加進來，就可以開始記帳。
      <div><button class="primary" type="button" onclick="switchTab('members')">加入成員</button></div></div>`;
    return;
  }
  const max = Math.max(1, ...rows.map((r) => Math.abs(Number(r.net_balance))));
  const board = $('#balanceBoard');
  board.classList.remove('ready');
  board.innerHTML = `
    <div class="board-axis">
      <span></span><span class="l">他欠別人</span><span class="r">別人欠他</span>
      <span class="sum">加總 <b id="boardSum">${money(state.balanceSum ?? 0)}</b></span>
    </div>` +
    rows.map((r) => {
      const net = Number(r.net_balance);
      const w = (Math.abs(net) / max) * 100;
      const cls = net > 0 ? 'pos' : net < 0 ? 'neg' : 'zero';
      const label = net > 0 ? '別人欠他' : net < 0 ? '他欠別人' : '已結清';
      return `<div class="board-row">
        <div class="who"><b>${esc(r.user_name)}</b><small>墊 ${money(r.total_paid)}／攤 ${money(r.total_owed)}</small></div>
        <div class="track left">${net < 0 ? `<div class="bar" style="width:${w}%"></div>` : ''}</div>
        <div class="track right">${net > 0 ? `<div class="bar" style="width:${w}%"></div>` : ''}</div>
        <div class="amt ${cls}">${net > 0 ? '+' : ''}${money(net)}<small>${label}</small></div>
      </div>`;
    }).join('');
  requestAnimationFrame(() => requestAnimationFrame(() => board.classList.add('ready')));
}

async function loadExpenses() {
  const rows = await api(`/api/groups/${state.groupId}/expenses`);
  const body = $('#expenseRows');
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty">這個群組還沒有支出。到「新增支出」記下第一筆吧。</td></tr>';
    return;
  }
  body.innerHTML = rows.map((e) => `
    <tr class="exp" data-id="${e.expense_id}" tabindex="0">
      <td class="date hide-sm">${e.expense_date}</td>
      <td class="title"><b>${esc(e.title)}</b><span class="cat">${esc(e.category)}</span>${e.invoice_no ? '<span class="inv-tag">發票</span>' : ''}</td>
      <td>${esc(e.payer_name)}</td>
      <td class="num">${money(e.amount)}</td>
      <td class="num hide-sm" style="font-weight:400;font-size:14px">${e.shares.length} 人</td>
      <td class="num"><button class="link-btn" data-del="${e.expense_id}">刪除</button></td>
    </tr>
    <tr class="detail" data-for="${e.expense_id}" hidden><td colspan="6">
      ${e.items && e.items.length ? `<div class="inv-detail"><span class="inv-no">發票 ${esc(e.invoice_no)}</span>${e.items.map((it) =>
        `<div class="inv-line"><span>${esc(it.item_name)} × ${Number(it.quantity)}</span><span class="num">${money(it.line_amount)}</span><span class="who">${esc(it.sharers)}</span></div>`).join('')}</div>` : ''}
      <div class="shares">${e.shares.map((s) => `<span class="share-chip">${esc(s.user_name)}<b>${money(s.share_amount)}</b></span>`).join('')}</div>
    </td></tr>`).join('');

  const toggle = (tr) => {
    const d = body.querySelector(`tr.detail[data-for="${tr.dataset.id}"]`);
    d.hidden = !d.hidden;
    tr.classList.toggle('open', !d.hidden);
  };
  body.querySelectorAll('tr.exp').forEach((tr) => {
    tr.addEventListener('click', (ev) => { if (!ev.target.dataset.del) toggle(tr); });
    tr.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') toggle(tr); });
  });
  body.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('刪除這筆支出？分攤明細會一起刪除，無法復原。')) return;
    try {
      await api(`/api/expenses/${b.dataset.del}`, { method: 'DELETE' });
      toast('已刪除支出');
      refreshAll();
    } catch (err) { toast(err.message, true); }
  }));
}

// ---------- 新增支出 ----------
function fillMemberSelects() {
  const opts = state.members.map((m) => `<option value="${m.user_id}">${esc(m.user_name)}</option>`).join('');
  $('#payerSelect').innerHTML = opts;
  $('#fromSelect').innerHTML = opts;
  $('#toSelect').innerHTML = opts;
  if (state.members.length > 1) $('#toSelect').selectedIndex = 1;
}

const mode = () => document.querySelector('input[name=mode]:checked').value;

function renderShareList() {
  const custom = mode() === 'custom';
  $('#shareList').innerHTML = state.members.map((m) => custom
    ? `<label class="share-item">${esc(m.user_name)}<input type="number" min="0" step="0.01" data-uid="${m.user_id}" placeholder="0"></label>`
    : `<label class="share-item on"><span class="who"><input type="checkbox" data-uid="${m.user_id}" checked>${esc(m.user_name)}</span><span class="preview" data-prev="${m.user_id}"></span></label>`
  ).join('');
  $('#shareList').querySelectorAll('input').forEach((i) => i.addEventListener('input', () => {
    if (i.type === 'checkbox') i.closest('.share-item').classList.toggle('on', i.checked);
    if (i.type === 'number') i.closest('.share-item').classList.toggle('on', Number(i.value) > 0);
    updateHint();
  }));
  updateHint();
}

// 預覽每人金額：規則和 sp_AddExpenseEqualSplit 相同（無條件捨去到分，尾差給 user_id 最小的人）
function equalPreview(amount, ids) {
  const cents = Math.round(amount * 100);
  const each = Math.floor(cents / ids.length);
  const first = Math.min(...ids);
  return Object.fromEntries(ids.map((id) => [id, (id === first ? cents - each * (ids.length - 1) : each) / 100]));
}

function updateHint() {
  const amount = Number($('#expenseForm').amount.value) || 0;
  const hint = $('#shareHint');
  if (mode() === 'equal') {
    const ids = [...document.querySelectorAll('#shareList input:checked')].map((i) => Number(i.dataset.uid));
    document.querySelectorAll('[data-prev]').forEach((p) => (p.textContent = ''));
    if (!ids.length) { hint.className = 'hint bad'; hint.textContent = '至少勾選一位要分攤的成員'; return; }
    if (amount > 0) {
      const prev = equalPreview(amount, ids);
      ids.forEach((id) => (document.querySelector(`[data-prev="${id}"]`).textContent = money(prev[id])));
    }
    hint.className = 'hint';
    hint.textContent = `${ids.length} 人均分。除不盡時，尾差由編號最小的成員負擔。`;
  } else {
    const sum = [...document.querySelectorAll('#shareList input')].reduce((s, i) => s + (Number(i.value) || 0), 0);
    const diff = Math.round((amount - sum) * 100) / 100;
    hint.className = 'hint ' + (diff === 0 && amount > 0 ? 'ok' : 'bad');
    hint.textContent = diff === 0 && amount > 0
      ? `分攤加總 ${money(sum)}，剛好等於總額`
      : `分攤加總 ${money(sum)}，和總額 ${money(amount)} 差 ${money(diff)}`;
  }
}

$('#expenseForm').addEventListener('input', (e) => { if (e.target.name === 'amount') updateHint(); });
document.querySelectorAll('input[name=mode]').forEach((r) => r.addEventListener('change', renderShareList));

$('#expenseForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.groupId) { toast('請先新增群組並加入成員', true); return; }
  const f = e.target;
  const body = {
    title: f.elements.title.value, amount: f.amount.value, category: f.category.value,
    expense_date: f.expense_date.value, payer_id: f.payer_id.value, mode: mode(),
  };
  if (body.mode === 'equal') {
    body.participants = [...document.querySelectorAll('#shareList input:checked')].map((i) => i.dataset.uid);
  } else {
    body.shares = [...document.querySelectorAll('#shareList input')]
      .filter((i) => Number(i.value) > 0)
      .map((i) => ({ user_id: i.dataset.uid, amount: i.value }));
  }

  // 一般情況先在網頁擋下明顯錯誤；示範模式則直接送到資料庫，讓預存程序 THROW + ROLLBACK
  if (!$('#skipCheck').checked && $('#shareHint').classList.contains('bad')) {
    toast($('#shareHint').textContent, true);
    return;
  }
  try {
    const r = await api(`/api/groups/${state.groupId}/expenses`, { method: 'POST', body });
    toast(`已新增支出「${body.title}」（編號 ${r.new_expense_id}）`);
    f.elements.title.value = ''; f.amount.value = '';
    renderShareList();
    await refreshAll();
  } catch (err) {
    toast('資料庫拒絕並 ROLLBACK：' + err.message, true);
    loadCheck();
  }
});

// ---------- 還款 ----------
async function loadSuggestions() {
  const rows = await api(`/api/groups/${state.groupId}/suggestions`);
  const ol = $('#suggestList');
  if (!rows.length) { ol.innerHTML = '<li class="done">大家的帳都結清了，不需要轉帳。</li>'; return; }
  ol.innerHTML = rows.map((r) => `
    <li>
      <span class="flow"><span class="from">${esc(r.from_name)}</span>${ARROW}<span class="to">${esc(r.to_name)}</span></span>
      <span class="amt">${money(r.amount)}</span>
      <button class="primary small" data-from="${r.from_user_id}" data-to="${r.to_user_id}" data-amt="${r.amount}">記錄還款</button>
    </li>`).join('');
  ol.querySelectorAll('button').forEach((b) => b.addEventListener('click', () =>
    addSettlement(b.dataset.from, b.dataset.to, b.dataset.amt)));
}

async function loadSettlements() {
  const rows = await api(`/api/groups/${state.groupId}/settlements`);
  $('#settleRows').innerHTML = rows.length ? rows.map((r) => `
    <tr><td class="date">${r.settled_at}</td><td>${esc(r.from_name)}</td><td>${esc(r.to_name)}</td><td class="num">${money(r.amount)}</td></tr>`).join('')
    : '<tr><td colspan="4" class="empty">還沒有還款紀錄。</td></tr>';
}

async function addSettlement(from, to, amount) {
  try {
    await api(`/api/groups/${state.groupId}/settlements`, {
      method: 'POST', body: { from_user_id: from, to_user_id: to, amount },
    });
    toast(`已記錄還款 ${money(amount)} 元`);
    await refreshAll();
    return true;
  } catch (err) { toast('資料庫拒絕：' + err.message, true); return false; }
}

$('#settleForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  if (await addSettlement(f.from_user_id.value, f.to_user_id.value, f.amount.value)) f.amount.value = '';
});

// ---------- 月報表 ----------
function initReportSelects() {
  const now = new Date();
  const y = now.getFullYear();
  const thisMonth = now.getMonth() + 1;
  $('#yearSelect').innerHTML = [y - 1, y].map((v) => `<option value="${v}" ${v === y ? 'selected' : ''}>${v} 年</option>`).join('');
  $('#monthSelect').innerHTML = Array.from({ length: 12 }, (_, i) => i + 1)
    .map((m) => `<option value="${m}" ${m === thisMonth ? 'selected' : ''}>${m} 月</option>`).join('');
}

async function loadReport() {
  if (!state.groupId) return;
  const y = $('#yearSelect').value, m = $('#monthSelect').value;
  try {
    const { categories, members } = await api(`/api/groups/${state.groupId}/report?year=${y}&month=${m}`);
    const total = categories.reduce((s, c) => s + Number(c['總金額']), 0);
    const count = categories.reduce((s, c) => s + Number(c['筆數']), 0);
    $('#reportTotal').innerHTML = `<b>${money(total)}</b><span>${y} 年 ${m} 月共 ${count} 筆支出</span>`;
    const max = Math.max(1, ...categories.map((c) => Number(c['總金額'])));
    $('#catChart').innerHTML = categories.length ? categories.map((c) => `
      <div class="cat-row"><span>${esc(c['類別'])}</span>
        <div class="track-bg"><div class="fill" style="width:${(Number(c['總金額']) / max) * 100}%"></div></div>
        <span class="num">${money(c['總金額'])}<small>${c['筆數']} 筆</small></span></div>`).join('')
      : '<p class="empty">這個月沒有支出。</p>';
    $('#reportRows').innerHTML = members.map((r) => {
      const d = Number(r['本月差額']);
      return `<tr><td>${esc(r['成員'])}</td><td class="num">${money(r['本月代墊'])}</td>
        <td class="num">${money(r['本月應付'])}</td>
        <td class="num" style="color:${d > 0 ? 'var(--pos)' : d < 0 ? 'var(--neg)' : 'inherit'}">${d > 0 ? '+' : ''}${money(d)}</td></tr>`;
    }).join('');
  } catch (err) { toast(err.message, true); }
}

$('#reportForm').addEventListener('submit', (e) => { e.preventDefault(); loadReport(); });

// ---------- 成員 ----------
function renderMembers() {
  $('#memberRows').innerHTML = state.members.length ? state.members.map((m) => `
    <tr><td><b style="font-weight:500">${esc(m.user_name)}</b></td>
      <td class="date">${esc(m.student_no)}</td>
      <td><span class="role ${m.member_role}">${m.member_role === 'admin' ? '管理員' : '成員'}</span></td>
      <td class="num"><button class="link-btn" data-remove="${m.user_id}" data-name="${esc(m.user_name)}">移除</button></td></tr>`).join('')
    : '<tr><td colspan="4" class="empty">還沒有成員，用右邊的表單加入第一位。</td></tr>';
  $('#memberRows').querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`把 ${b.dataset.name} 移出這個群組？`)) return;
    try {
      await api(`/api/groups/${state.groupId}/members/${b.dataset.remove}`, { method: 'DELETE' });
      toast(`已移除 ${b.dataset.name}`);
      await loadGroups(state.groupId);
    } catch (err) { toast(err.message, true); }
  }));
}

$('#memberForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.groupId) { toast('請先新增群組', true); return; }
  const f = e.target;
  try {
    const r = await api(`/api/groups/${state.groupId}/members`, {
      method: 'POST', body: { user_name: f.user_name.value, student_no: f.student_no.value },
    });
    toast(`已加入 ${r.user_name}`);
    f.reset();
    f.user_name.focus();
    await loadGroups(state.groupId);
  } catch (err) { toast(err.message, true); }
});

$('#deleteGroupBtn').addEventListener('click', async () => {
  const g = state.groups.find((x) => x.group_id === state.groupId);
  if (!g || !confirm(`刪除群組「${g.group_name}」？只有沒有任何支出和還款的群組可以刪除。`)) return;
  try {
    await api(`/api/groups/${g.group_id}`, { method: 'DELETE' });
    toast(`已刪除群組「${g.group_name}」`);
    await loadGroups();
  } catch (err) { toast(err.message, true); }
});

// ---------- 新增群組 ----------
function openGroupDialog() {
  $('#groupForm').reset();
  $('#groupDialog').showModal();
}
$('#groupCancel').addEventListener('click', () => $('#groupDialog').close());
$('#groupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    const r = await api('/api/groups', {
      method: 'POST', body: { group_name: f.group_name.value, group_type: f.group_type.value },
    });
    $('#groupDialog').close();
    toast(`已建立群組「${f.group_name.value}」，接著加入成員`);
    await loadGroups(r.new_group_id);
    switchTab('members');
    $('#memberForm').user_name.focus();
  } catch (err) { toast(err.message, true); }
});

// ---------- 分頁切換 ----------
function switchTab(name) {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + name));
  if (name === 'report' && state.groupId) loadReport();
  hooks.tabShown.forEach((fn) => fn(name));
  if (name === 'overview') {
    const board = $('#balanceBoard');
    board.classList.remove('ready');
    requestAnimationFrame(() => requestAnimationFrame(() => board.classList.add('ready')));
  }
}
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

// ---------- 啟動 ----------
$('#expenseForm').expense_date.value = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
initReportSelects();
loadGroups().catch((err) => toast('無法載入資料：' + err.message, true));
