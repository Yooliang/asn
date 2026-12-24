export const SESSION_KEY = 'asnConsoleSession';
export const IDLE_MS = 30 * 60_000;
export const LOGIN_MS = 12 * 60 * 60_000;
const RENEW_MS = 60_000;
const TOUCH_MS = 10_000;

export function createSession({ storage, base, anon, fetchFn, now = () => Date.now() }) {
  let renewing = null;

  const save = (s) => storage.setItem(SESSION_KEY, JSON.stringify(s));
  const end = () => storage.removeItem(SESSION_KEY);

  function read() {
    try {
      const s = JSON.parse(storage.getItem(SESSION_KEY));
      if (s && typeof s.access === 'string' && [s.expiresAt, s.loginAt, s.usedAt].every(Number.isFinite)) return s;
    } catch (e) {
      console.warn('[後台] 登入資料讀不懂，重新登入', e);
    }
    end();
    return null;
  }

  function check() {
    const s = storage.getItem(SESSION_KEY) === null ? null : read();
    if (!s) return { state: 'out' };
    const t = now();
    if (t - s.usedAt < IDLE_MS && t - s.loginAt < LOGIN_MS) return { state: 'in', session: s };
    end();
    return { state: 'expired' };
  }

  async function renew(s) {
    let res;
    try {
      res = await fetchFn(`${base}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', headers: { apikey: anon, 'content-type': 'application/json' }, body: JSON.stringify({ refresh_token: s.refresh }) });
    } catch (e) {
      console.warn('[後台] 續期連不上', e);
      return { state: 'offline' };
    }
    const body = await res.json().catch(() => null);
    if (res.status === 200 && typeof body?.access_token === 'string' && body.access_token) {
      const current = check();
      if (current.state !== 'in') return current;
      const next = { ...current.session, access: body.access_token, refresh: body.refresh_token || s.refresh, expiresAt: now() + (body.expires_in > 0 ? body.expires_in : 3600) * 1000 };
      save(next);
      return { state: 'in', token: next.access };
    }
    if (res.status >= 500 || res.status === 429) return { state: 'offline' };
    end();
    return { state: 'expired' };
  }

  return {
    check: () => check().state,
    start(tokens) {
      const t = now();
      save({ access: tokens.access, refresh: tokens.refresh, expiresAt: tokens.expiresAt, loginAt: t, usedAt: t });
    },
    touch() {
      const c = check();
      if (c.state === 'in' && now() - c.session.usedAt >= TOUCH_MS) save({ ...c.session, usedAt: now() });
      return c.state;
    },
    async token() {
      const c = check();
      if (c.state !== 'in') return c;
      if (c.session.expiresAt - now() > RENEW_MS) return { state: 'in', token: c.session.access };
      renewing ??= renew(c.session).finally(() => { renewing = null; });
      return renewing;
    },
    async leave() {
      const c = check();
      end();
      if (c.state !== 'in') return;
      try {
        await fetchFn(`${base}/auth/v1/logout?scope=local`, { method: 'POST', keepalive: true, headers: { apikey: anon, authorization: `Bearer ${c.session.access}` } });
      } catch (e) {
        console.warn('[後台] 登出沒有通知到後台，這個分頁已經登出', e);
      }
    },
  };
}
