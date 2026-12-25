(function () {
  const form = document.getElementById('loginForm');
  const user = document.getElementById('username');
  const pw = document.getElementById('password');
  const btn = document.getElementById('loginBtn');
  const toggle = document.getElementById('togglePw');
  const errBox = document.getElementById('loginError');
  const notice = document.getElementById('loginNotice');

  const q = new URLSearchParams(location.search);
  const msg = q.has('logout') ? '你已登出。' : q.has('expired') ? '登入已逾時，請重新登入。' : '';
  if (msg) { notice.textContent = msg; notice.hidden = false; }

  function showError(text) {
    errBox.textContent = text;
    errBox.hidden = false;
  }

  toggle.addEventListener('click', () => {
    const show = pw.type === 'password';
    pw.type = show ? 'text' : 'password';
    toggle.textContent = show ? '隱藏' : '顯示';
    toggle.setAttribute('aria-label', show ? '隱藏密碼' : '顯示密碼');
    toggle.setAttribute('aria-pressed', String(show));
    pw.focus();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.hidden = true;
    const username = user.value.trim();
    const password = pw.value;
    if (!username || !password) {
      showError('請輸入姓名與密碼');
      (username ? pw : user).focus();
      return;
    }
    btn.disabled = true;
    btn.textContent = '登入中…';
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        location.replace('/');
        return;
      }
      showError(data.error || '登入失敗，請再試一次');
      pw.value = '';
      pw.focus();
    } catch (err) {
      showError('無法連線到伺服器，請確認網站是否已啟動');
    } finally {
      btn.disabled = false;
      btn.textContent = '登入';
    }
  });
})();
