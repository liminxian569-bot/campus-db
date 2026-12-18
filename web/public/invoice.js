// 期末延伸：掃電子發票自動記帳
// 依財政部「電子發票證明聯二維條碼規格」解析左右兩個 QR Code：
//   左 QR：前 77 碼固定表頭（發票號碼 10、民國日期 7、隨機碼 4、銷售額 8 位 16 進位、總計額 8 位 16 進位、
//          買方統編 8、賣方統編 8、加密驗證 24），之後以「:」分隔：營業人自行使用區(10)、本 QR 品目筆數、
//          總品目筆數、中文編碼參數（0 Big5、1 UTF-8、2 Base64），再接「品名:數量:單價:」重複
//   右 QR：以「**」開頭，接續其餘品項
const inv = { left: null, right: null, parsed: null, stream: null, timer: null, leftAt: 0 };

const HEADER_RE = /^[A-Z]{2}\d{8}\d{7}[0-9A-Za-z]{4}[0-9A-Fa-f]{8}[0-9A-Fa-f]{8}\d{8}\d{8}/;
const latin1 = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');
const textBytes = (str) => new TextEncoder().encode(str);

function decodeBytes(bytes, enc) {
  if (enc === '0') {
    try { return new TextDecoder('big5').decode(new Uint8Array(bytes)); } catch (e) { /* 瀏覽器不支援時改用 UTF-8 */ }
  }
  return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
}

function base64ToUtf8(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  return new TextDecoder('utf-8').decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

// 解析左右兩個 QR Code 的原始位元組，回傳發票物件
function parseInvoice(leftBytes, rightBytes) {
  const head = latin1(leftBytes);
  if (!HEADER_RE.test(head)) throw new Error('這不是電子發票左邊的 QR Code');
  const no = head.slice(0, 10);
  const roc = head.slice(10, 17);
  const date = `${Number(roc.slice(0, 3)) + 1911}-${roc.slice(3, 5)}-${roc.slice(5, 7)}`;
  const total = parseInt(head.slice(29, 37), 16);
  const seller = head.slice(45, 53);

  // 表頭之後：:營業人自行使用區(10):本 QR 品目筆數:總品目筆數:編碼參數:品項…
  const rest = head.slice(77);
  let items = [], qrCount = 0, totalCount = 0, enc = '1';
  if (rest.startsWith(':')) {
    const afterArea = rest.slice(12); // 「:」+ 10 碼 +「:」
    const parts = afterArea.split(':');
    qrCount = Number(parts[0]) || 0;
    totalCount = Number(parts[1]) || 0;
    enc = parts[2] || '1';
    const offset = 77 + 12 + parts[0].length + 1 + parts[1].length + 1 + parts[2].length + 1;
    const leftItemBytes = Array.from(leftBytes).slice(offset);
    const rightItemBytes = rightBytes ? Array.from(rightBytes).slice(2) : []; // 去掉開頭的 **

    let text;
    if (enc === '2') {
      const raw = latin1(leftItemBytes) + latin1(rightItemBytes);
      try {
        text = base64ToUtf8(raw.replace(/:/g, ''));
        if (!text.includes(':')) throw new Error('not joined');
      } catch (e) {
        // 有些營業人只把品名各自做 Base64：逐欄解碼品名
        const t = raw.split(':');
        text = t.map((v, i) => (i % 3 === 0 && v ? (() => { try { return base64ToUtf8(v); } catch (x) { return v; } })() : v)).join(':');
      }
    } else {
      text = decodeBytes(leftItemBytes, enc) + decodeBytes(rightItemBytes, enc);
    }
    const tokens = text.split(':');
    for (let i = 0; i + 2 < tokens.length; i += 3) {
      const name = tokens[i].trim();
      const qty = Number(tokens[i + 1]);
      const price = Number(tokens[i + 2]);
      if (name && Number.isFinite(qty) && Number.isFinite(price)) items.push({ name, qty, price });
    }
  }
  return { invoice_no: no, invoice_date: date, seller_ubn: seller, total, items, qrCount, totalCount, encoding: enc };
}

// ---------- 掃描 ----------
function tryDecode(ctx, x, y, w, h) {
  if (w < 40 || h < 40) return null;
  const img = ctx.getImageData(x, y, w, h);
  return jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' });
}

// 從一張畫面找 QR Code：整張、左半、右半各試一次（jsQR 一次只認一個）
function scanFrame(source, w, h) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1400 / Math.max(w, h));
  canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const W = canvas.width, H = canvas.height;
  const found = [];
  [[0, 0, W, H], [0, 0, Math.round(W * 0.55), H], [Math.round(W * 0.45), 0, W - Math.round(W * 0.45), H]].forEach(([x, y, cw, ch]) => {
    const r = tryDecode(ctx, x, y, cw, ch);
    if (r) found.push(r);
  });
  found.forEach(acceptCode);
}

function acceptCode(code) {
  const bytes = code.binaryData && code.binaryData.length ? code.binaryData : Array.from(textBytes(code.data));
  const head = latin1(bytes.slice(0, 2));
  if (head === '**') {
    if (!inv.right) { inv.right = bytes; markPill('#qrRight'); }
  } else if (HEADER_RE.test(latin1(bytes.slice(0, 77)))) {
    if (!inv.left) { inv.left = bytes; inv.leftAt = Date.now(); markPill('#qrLeft'); }
  }
  maybeFinish();
}

function markPill(sel) { $(sel).classList.add('ok'); }

function maybeFinish(force = false) {
  if (!inv.left) return;
  let p;
  try { p = parseInvoice(inv.left, inv.right); } catch (e) { toast(e.message, true); inv.left = null; return; }
  const complete = p.totalCount > 0 && p.items.length >= p.totalCount;
  // 品項齊了、或兩個 QR 都掃到、或左邊掃到後等了 3 秒還找不到右邊，就進入下一步
  if (complete || inv.right || force || Date.now() - inv.leftAt > 3000) {
    stopCamera();
    showInvoice(p);
  }
}

async function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast('這個瀏覽器無法開啟鏡頭，請改用「上傳發票照片」', true);
    return;
  }
  resetScan();
  try {
    inv.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } });
  } catch (e) {
    toast('無法開啟鏡頭：' + e.message, true);
    return;
  }
  const v = $('#camVideo');
  v.srcObject = inv.stream;
  await v.play();
  $('#scanBox').classList.add('live');
  $('#camBtn').textContent = '停止掃描';
  inv.timer = setInterval(() => {
    if (v.videoWidth) scanFrame(v, v.videoWidth, v.videoHeight);
    if (inv.left) maybeFinish();
  }, 250);
}

function stopCamera() {
  clearInterval(inv.timer);
  inv.timer = null;
  if (inv.stream) inv.stream.getTracks().forEach((t) => t.stop());
  inv.stream = null;
  $('#scanBox').classList.remove('live');
  $('#camBtn').textContent = '開啟鏡頭掃描';
}

function resetScan() {
  stopCamera();
  inv.left = inv.right = inv.parsed = null;
  $('#qrLeft').classList.remove('ok');
  $('#qrRight').classList.remove('ok');
  $('#invoiceForm').hidden = true;
  $('#scanPreview').hidden = true;
  $('#scanEmpty').hidden = false;
}

$('#camBtn').addEventListener('click', () => (inv.stream ? stopCamera() : startCamera()));

$('#invoiceFile').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  resetScan();
  const img = $('#scanPreview');
  img.onload = () => {
    $('#scanEmpty').hidden = true;
    img.hidden = false;
    scanFrame(img, img.naturalWidth, img.naturalHeight);
    if (!inv.left) toast('照片裡找不到發票左邊的 QR Code，請拍清楚一點再試', true);
    else maybeFinish(true);
  };
  img.src = URL.createObjectURL(file);
});

$('#qrTextBtn').addEventListener('click', () => {
  const lines = $('#qrText').value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  resetScan();
  lines.forEach((l) => acceptCode({ data: l, binaryData: Array.from(textBytes(l)) }));
  if (!inv.left) toast('找不到發票左邊 QR Code 的內容', true);
  else maybeFinish(true);
});

// ---------- 品項分攤 ----------
function showInvoice(p) {
  inv.parsed = p;
  const ids = state.members.map((m) => m.user_id);
  p.items.forEach((it) => (it.sharers = [...ids]));
  const diff = Math.round((p.total - p.items.reduce((s, it) => s + it.qty * it.price, 0)) * 100) / 100;
  if (diff !== 0) p.items.push({ name: '其他（發票未列出的品項）', qty: 1, price: diff, sharers: [...ids], filler: true });

  $('#invNo').textContent = `${p.invoice_no.slice(0, 2)}-${p.invoice_no.slice(2)}`;
  $('#invDate').textContent = p.invoice_date;
  $('#invSeller').textContent = p.seller_ubn;
  $('#invTotal').textContent = 'NT$ ' + money(p.total);
  const f = $('#invoiceForm');
  f.elements.title.value = p.items.filter((i) => !i.filler).slice(0, 2).map((i) => i.name).join('、') + (p.items.length > 2 ? ' 等' : '');
  $('#invPayer').innerHTML = state.members.map((m) => `<option value="${m.user_id}">${esc(m.user_name)}</option>`).join('');
  f.hidden = false;
  renderItems();
  f.scrollIntoView({ behavior: 'smooth', block: 'start' });
  toast(`已讀取發票 ${p.invoice_no}，共 ${p.items.length} 個品項`);
}

function renderItems() {
  const p = inv.parsed;
  $('#invItems').innerHTML = p.items.map((it, i) => `
    <tr${it.filler ? ' class="filler"' : ''}>
      <td><b style="font-weight:500">${esc(it.name)}</b></td>
      <td class="num">${it.qty}</td>
      <td class="num">${money(it.price)}</td>
      <td class="num">${money(it.qty * it.price)}</td>
      <td><div class="who-chips">${state.members.map((m) =>
        `<button type="button" class="who-chip${it.sharers.includes(m.user_id) ? ' on' : ''}" data-i="${i}" data-u="${m.user_id}">${esc(m.user_name)}</button>`).join('')}</div></td>
    </tr>`).join('');
  $('#invItems').querySelectorAll('.who-chip').forEach((b) => b.addEventListener('click', () => {
    const it = p.items[Number(b.dataset.i)];
    const u = Number(b.dataset.u);
    it.sharers = it.sharers.includes(u) ? it.sharers.filter((x) => x !== u) : [...it.sharers, u];
    renderItems();
  }));
  updatePreview();
}

// 預覽每人應付：規則與 sp_AddInvoiceExpense 相同（每個品項均分、無條件捨去到分、尾差給編號最小的人）
function updatePreview() {
  const p = inv.parsed;
  const per = {};
  let missing = 0;
  p.items.forEach((it) => {
    if (!it.sharers.length) { missing++; return; }
    const cents = Math.round(it.qty * it.price * 100);
    const n = it.sharers.length;
    const each = Math.trunc(cents / n);
    const first = Math.min(...it.sharers);
    it.sharers.forEach((u) => (per[u] = (per[u] || 0) + (u === first ? cents - each * (n - 1) : each)));
  });
  $('#invPreview').innerHTML = state.members.filter((m) => per[m.user_id]).map((m) =>
    `<span class="share-chip">${esc(m.user_name)}<b>${money(per[m.user_id] / 100)}</b></span>`).join('');
  const hint = $('#invHint');
  if (missing) { hint.className = 'hint bad'; hint.textContent = `有 ${missing} 個品項還沒有選分攤的人`; }
  else if (p.items.some((i) => i.filler)) { hint.className = 'hint'; hint.textContent = 'QR Code 沒有列出全部品項，差額已放在「其他」一行，可以指定由誰分攤。'; }
  else { hint.className = 'hint ok'; hint.textContent = `${p.items.length} 個品項合計 ${money(p.total)}，等於發票總額`; }
}

$('#invReset').addEventListener('click', resetScan);

$('#invoiceForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const p = inv.parsed;
  if (!state.groupId || !p) return;
  if (p.items.some((it) => !it.sharers.length)) { toast($('#invHint').textContent, true); return; }
  const f = e.target;
  try {
    const r = await api(`/api/groups/${state.groupId}/invoice-expenses`, {
      method: 'POST',
      body: {
        payer_id: f.payer_id.value, title: f.elements.title.value, category: f.category.value,
        invoice: { invoice_no: p.invoice_no, invoice_date: p.invoice_date, seller_ubn: p.seller_ubn, total: p.total,
          items: p.items.map((it) => ({ name: it.name, qty: it.qty, price: it.price, sharers: it.sharers })) },
      },
    });
    toast(`已用發票 ${p.invoice_no} 記帳（支出編號 ${r.new_expense_id}）`);
    resetScan();
    await refreshAll();
    switchTab('overview');
  } catch (err) {
    toast('資料庫拒絕並 ROLLBACK：' + err.message, true);
  }
});

hooks.groupChanged.push(() => { if (inv.parsed) resetScan(); });
hooks.tabShown.push((name) => { if (name !== 'invoice') stopCamera(); });
