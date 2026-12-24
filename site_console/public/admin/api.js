export function createApi({ base, session, fetchFn }) {
  return async function run(action, args = {}) {
    const t = await session.token();
    if (t.state !== 'in') return { kind: t.state };
    let res;
    try {
      res = await fetchFn(`${base}/v1/relay?action=console`, { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json', 'x-asn-user': `Bearer ${t.token}` }, body: JSON.stringify({ do: action, args }) });
    } catch (e) {
      console.warn('[後台] 連不上', e);
      return { kind: 'offline' };
    }
    if (res.status === 403) return { kind: 'refused' };
    const body = await res.json().catch(() => null);
    if (res.status === 200 && body?.ok === true) return { kind: 'ok', result: body.result };
    return res.status === 400 && typeof body?.error === 'string' ? { kind: 'error', code: body.error } : { kind: 'offline' };
  };
}
