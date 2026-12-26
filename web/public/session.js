(function () {
  const nativeFetch = window.fetch.bind(window);
  let me = null;
  let loading = null;

  function toLogin(reason) {
    if (location.pathname.startsWith('/login')) return;
    location.replace(reason ? `/login?${reason}=1` : '/login');
  }

  function render() {
    const area = document.getElementById('userArea');
    const name = document.getElementById('userName');
    if (!area || !name || !me) return;
    name.textContent = me.username;
    area.hidden = false;
  }

  function loadMe() {
    if (!loading) {
      loading = nativeFetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })
        .then((r) => {
          if (r.status === 401) { toLogin('expired'); return new Promise(() => { }); }
          if (!r.ok) throw new Error('無法取得登入資訊');
          return r.json();
        })
        .then((data) => { me = data; render(); return me; })
        .catch((err) => { loading = null; throw err; });
    }
    return loading;
  }

  function sameOrigin(input) {
    const url = typeof input === 'string' ? input : input && input.url;
    if (!url) return false;
    try { return new URL(url, location.href).origin === location.origin; } catch (e) { return false; }
  }

  window.fetch = async function (input, init) {
    const opts = { ...(init || {}) };
    const method = String(opts.method || (input && input.method) || 'GET').toUpperCase();
    const local = sameOrigin(input);
    if (local) opts.credentials = 'same-origin';
    if (local && !['GET', 'HEAD'].includes(method)) {
      const info = await loadMe();
      const headers = new Headers(opts.headers || (input && input.headers) || {});
      headers.set('X-CSRF-Token', info.csrf);
      opts.headers = headers;
    }
    const res = await nativeFetch(input, opts);
    if (local && res.status === 401) toLogin('expired');
    return res;
  };

  document.addEventListener('DOMContentLoaded', () => {
    loadMe().catch(() => { });
    const btn = document.getElementById('logoutBtn');
    if (btn) {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try { await window.fetch('/api/auth/logout', { method: 'POST' }); } catch (e) { }
        location.replace('/login?logout=1');
      });
    }
  });
})();
