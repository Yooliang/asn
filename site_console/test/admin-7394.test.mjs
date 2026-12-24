import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createApi } from '../public/admin/api.js';
import { PAGES, pick } from '../public/admin/pages.js';
import { createSession, IDLE_MS, LOGIN_MS, SESSION_KEY } from '../public/admin/session.js';
import { ADMIN_OPEN, isOpen, PREVIEW_KEY } from '../public/admin/switch.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const box = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), size: () => m.size };
};
const reply = (status, body) => ({ status, ok: status < 300, json: async () => body });
const TOKENS = { access: 'a1', refresh: 'r1', expiresAt: 3_600_000 };

function rig(answer = () => reply(200, {})) {
  const w = { t: 0, calls: [], storage: box(), answer };
  const fetchFn = async (url, init) => {
    w.calls.push({ url, init });
    return w.answer(url, init);
  };
  w.session = createSession({ storage: w.storage, base: 'https://relay.test', anon: 'pub', fetchFn, now: () => w.t });
  w.run = createApi({ base: 'https://relay.test', session: w.session, fetchFn });
  return w;
}

test('#7394 半小時沒動作就登出，一直有動作最久十二小時；登出後分頁裡沒有留下憑證', async () => {
  const w = rig();
  assert.equal(w.session.check(), 'out');
  w.session.start(TOKENS);
  w.t = IDLE_MS - 1;
  assert.equal(w.session.touch(), 'in');
  w.t += IDLE_MS - 1;
  assert.equal(w.session.check(), 'in');
  w.t += 1;
  assert.equal(w.session.touch(), 'expired');
  assert.deepEqual([w.session.check(), w.storage.size()], ['out', 0]);
  w.session.start(TOKENS);
  const from = w.t;
  while (w.t - from < LOGIN_MS - 60_000) { w.t += 60_000; assert.equal(w.session.touch(), 'in'); }
  w.t += 60_000;
  assert.equal(w.session.check(), 'expired');
  w.session.start(TOKENS);
  await w.session.leave();
  assert.equal(w.storage.size(), 0);
  assert.match(w.calls.at(-1).url, /\/auth\/v1\/logout\?scope=local$/);
  assert.equal(w.calls.at(-1).init.headers.authorization, 'Bearer a1');
});

test('#7394 憑證快到期先換新的，兩個動作同時問只換一次；換不到就登出，連不上不登出', async () => {
  const w = rig((url) => (url.includes('/token') ? reply(200, { access_token: 'a2', refresh_token: 'r2', expires_in: 3600 }) : reply(200, { ok: true, result: 1 })));
  w.session.start({ ...TOKENS, expiresAt: 30_000 });
  assert.deepEqual(await Promise.all([w.run('me'), w.run('me')]), [{ kind: 'ok', result: 1 }, { kind: 'ok', result: 1 }]);
  assert.equal(w.calls.filter((c) => c.url.includes('/token')).length, 1);
  assert.deepEqual(w.calls.filter((c) => c.url.includes('/v1/relay')).map((c) => c.init.headers['x-asn-user']), ['Bearer a2', 'Bearer a2']);
  assert.equal(JSON.parse(w.storage.getItem(SESSION_KEY)).refresh, 'r2');
  for (const [answer, kind, left] of [[() => reply(400, {}), 'expired', 0], [() => reply(503, {}), 'offline', 1], [() => { throw new Error('斷線'); }, 'offline', 1]]) {
    const x = rig(answer);
    x.session.start({ ...TOKENS, expiresAt: 0 });
    assert.deepEqual([await x.run('me'), x.storage.size()], [{ kind }, left]);
  }
});

test('#7394 每個動作都走同一個網址，沒登入不送出；沒有權限、做不成、連不上分得開', async () => {
  const w = rig(() => reply(200, { ok: true, result: { a: 1 } }));
  assert.deepEqual([await w.run('me'), w.calls.length], [{ kind: 'out' }, 0]);
  w.session.start(TOKENS);
  assert.deepEqual(await w.run('log_list', { before_id: 3 }), { kind: 'ok', result: { a: 1 } });
  assert.deepEqual([w.calls[0].url, w.calls[0].init.method, w.calls[0].init.body], ['https://relay.test/v1/relay?action=console', 'POST', '{"do":"log_list","args":{"before_id":3}}']);
  for (const [answer, want] of [[() => reply(403, { error: 'no_permission' }), { kind: 'refused' }], [() => reply(400, { error: 'not_found' }), { kind: 'error', code: 'not_found' }], [() => reply(500, { error: 'internal' }), { kind: 'offline' }], [() => { throw new Error('斷線'); }, { kind: 'offline' }]]) {
    w.answer = answer;
    assert.deepEqual(await w.run('me'), want);
  }
});

test('#7394 選單照做得到的動作顯示；看不到的頁直接打網址也進不去', () => {
  const pages = [{ id: 'board', needs: null }, { id: 'goods', needs: 'explore_list' }, { id: 'log', needs: 'log_list' }];
  const ids = (me, hash, current) => { const r = pick(pages, me, hash, current); return [r.menu.map((p) => p.id).join(), r.page?.id ?? null]; };
  const owner = { actions: ['me', 'explore_list', 'log_list'] }, ops = { actions: ['me'] };
  assert.deepEqual(ids(owner, ''), ['board,goods,log', 'board']);
  assert.deepEqual(ids(owner, '#/log'), ['board,goods,log', 'log']);
  assert.deepEqual(ids(ops, '#/log'), ['board', null]);
  assert.deepEqual(ids(owner, '#/nope'), ['board,goods,log', null]);
  assert.deepEqual(ids(owner, '#s-prs', pages[2]), ['board,goods,log', 'log']);
  assert.deepEqual([PAGES[0].id, PAGES[0].needs], ['board', null]);
  assert.ok(PAGES.slice(1).every((p) => typeof p.needs === 'string' && p.needs));
});

test('#7394 預設關著；自己的瀏覽器設了試看才打得開', () => {
  const s = box();
  assert.deepEqual([ADMIN_OPEN, isOpen(s)], [false, false]);
  s.setItem(PREVIEW_KEY, '1');
  assert.equal(isOpen(s), true);
});

test('#7394 網頁檔裡沒有任何帳號或名單；安全標頭只多准連 ASN 後台', () => {
  for (const f of readdirSync(new URL('../public/admin/', import.meta.url))) {
    const text = read(`public/admin/${f}`);
    assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.\w+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/i, f);
    if (f !== 'config.mjs') assert.doesNotMatch(text, /innerHTML|insertAdjacentHTML|outerHTML|eval\(/, f);
  }
  const headers = Object.fromEntries(JSON.parse(read('firebase.json')).hosting.headers[0].headers.map((h) => [h.key, h.value]));
  assert.match(headers['Content-Security-Policy'], /connect-src 'self' https:\/\/\*\.firebasedatabase\.app https:\/\/relay\.myasn\.app;/);
  assert.match(headers['Content-Security-Policy'], /default-src 'none'; script-src 'self';.*frame-src 'self'; frame-ancestors 'self'/);
});
