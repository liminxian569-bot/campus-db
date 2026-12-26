const audit = { page: 1, pageSize: 20, total: 0, filter: {}, loaded: false, busy: false };

const AUDIT_ACTIONS = {
  EXPENSE_CREATE: '新增支出',
  INVOICE_EXPENSE_CREATE: '掃發票記帳',
  EXPENSE_UPDATE: '修改支出',
  EXPENSE_DELETE: '刪除支出',
  SETTLEMENT_CREATE: '新增還款',
  SETTLEMENT_UPDATE: '修改還款',
  SETTLEMENT_DELETE: '刪除還款',
  GROUP_CREATE: '建立群組',
  GROUP_UPDATE: '修改群組',
  GROUP_DELETE: '刪除群組',
  MEMBER_ADD: '加入成員',
  MEMBER_UPDATE: '修改成員',
  MEMBER_REMOVE: '移除成員',
};
const AUDIT_KIND = (a) => (a.endsWith('DELETE') || a === 'MEMBER_REMOVE' ? 'del' : a.endsWith('UPDATE') ? 'upd' : 'add');
const AUDIT_FIELDS = [
  ['title', '項目'], ['amount', '金額'], ['category', '類別'], ['expense_date', '日期'], ['payer_name', '付款人'],
  ['from_name', '還款人'], ['to_name', '收款人'], ['settled_at', '還款時間'],
  ['group_name', '群組名稱'], ['group_type', '群組類型'], ['user_name', '成員'], ['member_role', '角色'],
  ['invoice', '電子發票'], ['shares', '分攤'],
];
const ROLE = { admin: '管理者', member: '一般成員' };

function auditValue(key, v) {
  if (v === null || v === undefined) return '—';
  if (key === 'amount') return `${money(v)} 元`;
  if (key === 'member_role') return ROLE[v] || String(v);
  if (key === 'shares') return Array.isArray(v) && v.length ? v.map((s) => `${s.user_name} ${money(s.share_amount)}`).join('、') : '—';
  if (key === 'invoice') {
    const items = Array.isArray(v.items) ? '；品項：' + v.items.map((i) => `${i.item_name} ×${Number(i.quantity)} ${money(i.line_amount)}`).join('、') : '';
    return `${v.invoice_no}，${v.invoice_date}，總計 ${money(v.total_amount)} 元${items}`;
  }
  return String(v);
}

function auditDiff(row) {
  const o = row.old_value || {}, n = row.new_value || {};
  const keys = AUDIT_FIELDS.filter(([k]) => k in o || k in n);
  if (!keys.length) return '<p class="audit-empty">沒有可顯示的欄位</p>';
  const showOld = !!row.old_value, showNew = !!row.new_value;
  const head = `<tr><th>欄位</th>${showOld ? `<th>${showNew ? '修改前' : '刪除前的資料'}</th>` : ''}${showNew ? `<th>${showOld ? '修改後' : '新增的資料'}</th>` : ''}</tr>`;
  const body = keys.map(([k, label]) => {
    const a = auditValue(k, o[k]), b = auditValue(k, n[k]);
    const changed = showOld && showNew && JSON.stringify(o[k]) !== JSON.stringify(n[k]);
    return `<tr${changed ? ' class="changed"' : ''}><th>${esc(label)}</th>${showOld ? `<td>${esc(a)}</td>` : ''}${showNew ? `<td>${esc(b)}</td>` : ''}</tr>`;
  }).join('');
  return `<table class="audit-diff">${head}${body}</table>`;
}

function auditSource(row) {
  if (row.source === 'ai') return `<span class="src ai">AI Agent</span>${row.request_ref ? `<small>${esc(row.request_ref)}</small>` : ''}`;
  if (row.source === 'db') return `<span class="src db">資料庫直接操作</span>${row.db_login ? `<small>${esc(row.db_login)}</small>` : ''}`;
  return '<span class="src manual">手動操作</span>';
}

function renderAudit(data) {
  audit.total = data.total;
  const rows = data.rows;
  const tb = $('#auditRows');
  if (!rows.length) {
    tb.innerHTML = '<tr><td colspan="5" class="empty">沒有符合條件的操作紀錄。新增一筆支出或還款後，這裡會出現紀錄。</td></tr>';
  } else {
    tb.innerHTML = rows.map((r) => {
      const kind = AUDIT_KIND(r.action_type);
      const label = AUDIT_ACTIONS[r.action_type] || r.action_type;
      const text = r.summary.startsWith(label) ? r.summary.slice(label.length).replace(/^[：:]\s*/, '') : r.summary;
      const subject = r.subject_name && r.operator_name && r.subject_name !== r.operator_name && ['EXPENSE_CREATE', 'INVOICE_EXPENSE_CREATE', 'SETTLEMENT_CREATE'].includes(r.action_type)
        ? `<small class="on-behalf">替 ${esc(r.subject_name)} 記帳</small>` : '';
      return `<tr class="exp audit-row" data-id="${r.audit_id}" tabindex="0" aria-expanded="false">
        <td class="audit-time">${esc(r.created_at.slice(5, 16))}<small>${esc(r.created_at.slice(0, 4))}</small></td>
        <td><b>${esc(r.operator_name || '—')}</b>${subject}</td>
        <td class="hide-sm">${esc(r.group_name || '—')}</td>
        <td><span class="act ${kind}">${esc(label)}</span> ${esc(text)}</td>
        <td class="hide-sm">${auditSource(r)}</td>
      </tr>
      <tr class="detail audit-detail" hidden><td colspan="5">${auditDiff(r)}<p class="audit-meta">紀錄編號 #${r.audit_id}・對象 ${esc(r.target_type)} #${r.target_id}</p></td></tr>`;
    }).join('');
  }
  const pages = Math.max(1, Math.ceil(data.total / audit.pageSize));
  $('#auditInfo').textContent = `共 ${data.total} 筆，第 ${Math.min(audit.page, pages)} ／ ${pages} 頁`;
  $('#auditPrev').disabled = audit.page <= 1;
  $('#auditNext').disabled = audit.page >= pages;
}

async function loadAuditOptions() {
  const o = await api('/api/audit/options');
  const keep = (sel) => sel.value;
  const acc = $('#auditAccount'), act = $('#auditAction'), grp = $('#auditGroup');
  const a0 = keep(acc), b0 = keep(act), c0 = keep(grp);
  acc.innerHTML = '<option value="">全部</option>' + o.operators.map((x) => `<option value="${x.account_id}">${esc(x.operator_name)}</option>`).join('');
  act.innerHTML = '<option value="">全部</option>' + Object.entries(AUDIT_ACTIONS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  grp.innerHTML = '<option value="">全部群組</option>' + o.groups.map((g) => `<option value="${g.group_id}">${esc(g.group_name || `群組 ${g.group_id}`)}${g.deleted ? '（已刪除）' : ''}</option>`).join('');
  acc.value = a0; act.value = b0; grp.value = c0;
}

async function loadAudit() {
  if (audit.busy) return;
  audit.busy = true;
  try {
    const p = new URLSearchParams({ page: audit.page, page_size: audit.pageSize });
    Object.entries(audit.filter).forEach(([k, v]) => { if (v) p.set(k, v); });
    const data = await api('/api/audit?' + p.toString());
    renderAudit(data);
  } catch (err) {
    $('#auditRows').innerHTML = `<tr><td colspan="5" class="empty">${esc(err.message)}</td></tr>`;
    $('#auditInfo').textContent = '';
  } finally {
    audit.busy = false;
  }
}

async function openAudit() {
  try { await loadAuditOptions(); } catch (e) { }
  await loadAudit();
  audit.loaded = true;
}

$('#auditFilter').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target).entries());
  if (f.from && f.to && f.from > f.to) { toast('開始日期不能晚於結束日期', true); return; }
  audit.filter = f;
  audit.page = 1;
  loadAudit();
});
$('#auditReset').addEventListener('click', () => {
  $('#auditFilter').reset();
  audit.filter = {};
  audit.page = 1;
  loadAudit();
});
$('#auditPrev').addEventListener('click', () => { if (audit.page > 1) { audit.page -= 1; loadAudit(); } });
$('#auditNext').addEventListener('click', () => { audit.page += 1; loadAudit(); });

const toggleAudit = (tr) => {
  const d = tr.nextElementSibling;
  const open = d.hidden;
  d.hidden = !open;
  tr.classList.toggle('open', open);
  tr.setAttribute('aria-expanded', String(open));
};
$('#auditRows').addEventListener('click', (e) => { const tr = e.target.closest('tr.audit-row'); if (tr) toggleAudit(tr); });
$('#auditRows').addEventListener('keydown', (e) => {
  const tr = e.target.closest('tr.audit-row');
  if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleAudit(tr); }
});

hooks.tabShown.push((name) => { if (name === 'audit') openAudit(); });
hooks.refreshed.push(() => { if ($('#tab-audit').classList.contains('active')) openAudit(); });
