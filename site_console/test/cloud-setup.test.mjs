import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PERMISSIONS, SETUP_LIMIT_S } from '../cloud/config.mjs';
import { DB_WAIT_MS } from '../cloud/db.mjs';
import { SECRET_WAIT_MS } from '../cloud/google.mjs';
import { createSetup, digest, EXCHANGE_MS, newLink } from '../cloud/setup.mjs';
import { fakeDb, PEM, reply, T0 } from '../test-helpers/cloud-world.mjs';

const MADE = { id: 77, slug: 'asn-console-yooliang', owner: { login: 'Yooliang' }, permissions: PERMISSIONS, pem: PEM, client_secret: 'CLIENT-SECRET', webhook_secret: 'HOOK-SECRET' };
const CODE = 'a'.repeat(40);

function place({ made = reply(201, MADE), app, ready = true, addFails = 0 } = {}) {
  const link = newLink(T0);
  const answers = [made].flat();
  let failing = addFails;
  const s = { clock: T0, wait: { github: 0, secret: 0 }, logs: [], requests: [], stored: [], link, db: fakeDb({ 'collector/setup': link.record, ...(app ? { 'collector/app': app } : {}) }) };
  s.setup = createSetup({
    db: s.db,
    now: () => s.clock,
    log: (level, msg) => s.logs.push(`${level} ${msg}`),
    fetch: async (url, options) => {
      s.requests.push({ url, ...options });
      s.clock += s.wait.github;
      const a = answers[Math.min(s.requests.length, answers.length) - 1];
      if (a instanceof Error) throw a;
      return a;
    },
    sleep: async (ms) => {
      s.clock += ms;
    },
    secrets: {
      ready: async () => ready,
      add: async (pem) => {
        failing -= 1;
        s.clock += s.wait.secret;
        if (failing >= 0) throw new Error('存不進去（403）');
        s.stored.push(pem);
      },
    },
  });
  s.begin = (...given) => s.setup.begin({ code: given.length ? given[0] : link.code });
  s.state = (page) => page.html.match(/state=([\w-]+)/)?.[1];
  return s;
}
const leaks = (s, pages) => /PRIVATE KEY|CLIENT-SECRET|HOOK-SECRET/.test(JSON.stringify([pages, s.logs, [...s.db.data]])) || JSON.stringify([pages, s.logs, [...s.db.data]]).includes(PEM.split('\n')[1]);

test('一次走完：連結 → GitHub 確認 → 存私鑰 → 請他按安裝', async () => {
  const s = place();
  const open = await s.setup.open();
  assert.equal(open.status, 200);
  assert.ok(!open.html.includes(s.link.code));

  const go = await s.begin();
  assert.equal(go.status, 200);
  assert.match(go.html, /action="https:\/\/github\.com\/organizations\/Yooliang\/settings\/apps\/new\?state=/);
  const manifest = JSON.parse(go.html.match(/name="manifest" value="([^"]+)"/)[1].replaceAll('&quot;', '"'));
  assert.equal(manifest.public, false);
  assert.deepEqual(manifest.default_permissions, PERMISSIONS);
  assert.equal(manifest.redirect_url, 'https://asia-east1-asnmessenger.cloudfunctions.net/consoleAppCallback');
  assert.equal('hook_attributes' in manifest, false);

  const done = await s.setup.finish({ code: CODE, state: s.state(go) });
  assert.equal(done.status, 200);
  assert.equal(s.requests[0].url, `https://api.github.com/app-manifests/${CODE}/conversions`);
  assert.match(done.html, /https:\/\/github\.com\/apps\/asn-console-yooliang\/installations\/new/);
  assert.deepEqual(s.stored, [PEM]);
  assert.deepEqual(s.db.data.get('collector/app'), { id: 77, slug: 'asn-console-yooliang', at: T0 });
  assert.equal(s.db.data.has('collector/setup'), false);
  assert.equal(leaks(s, [open, go, done]), false);
});

test('權限清單：只有列出來的，沒有改檢查流程的權限', () => {
  assert.deepEqual(PERMISSIONS, { contents: 'write', pull_requests: 'write', checks: 'read', actions: 'read', statuses: 'read', issues: 'read', metadata: 'read' });
});

test('連結：夠長、每次不同、資料庫裡只有指紋', () => {
  const [a, b] = [newLink(T0), newLink(T0)];
  assert.notEqual(a.code, b.code);
  assert.ok(Buffer.from(a.code, 'base64url').length >= 32);
  assert.ok(a.url.endsWith(`consoleAppSetup#${a.code}`)); 
  assert.equal(JSON.stringify(a.record).includes(a.code), false);
  assert.equal(a.record.code, digest(a.code));
});

test('連結用過就作廢、過期不收、碼不對不收；碼不對不會把好的連結用掉', async () => {
  const s = place();
  for (const bad of ['', undefined, ['x'], 'x'.repeat(43), `${s.link.code}x`]) assert.equal((await s.begin(bad)).status, 403);
  assert.equal((await s.begin()).status, 200);
  assert.equal((await s.begin()).status, 403);

  const late = place();
  late.clock += 31 * 60_000;
  assert.equal((await late.begin()).status, 403);
  const none = place();
  await none.db.set('collector/setup', null);
  assert.equal((await none.begin()).status, 403);
});

test('存私鑰的地方還沒準備好：先說，連結留著可以再按', async () => {
  const s = place({ ready: false });
  assert.equal((await s.begin()).status, 503);
  assert.equal(s.db.data.get('collector/setup').step, 'issued');
});

test('收回呼：沒按過連結、state 不對、重複送、過期都拒絕，不會去跟 GitHub 換私鑰', async () => {
  const s = place();
  assert.equal((await s.setup.finish({ code: CODE, state: 'x'.repeat(43) })).status, 403);
  const state = s.state(await s.begin());
  const other = newLink(T0).code; 
  for (const bad of [{ code: CODE }, { code: CODE, state: other }, { code: CODE, state: `${state}x` }, { code: CODE, state: [state] }, { code: '../../x', state }, { state }]) assert.equal((await s.setup.finish(bad)).status, 403);
  assert.equal(s.requests.length, 0);
  assert.equal((await s.setup.finish({ code: CODE, state })).status, 200);
  assert.equal((await s.setup.finish({ code: CODE, state })).status, 409);
  assert.equal(s.requests.length, 1);

  const late = place();
  const old = late.state(await late.begin());
  late.clock += 61 * 60_000;
  assert.equal((await late.setup.finish({ code: CODE, state: old })).status, 403);
  assert.equal(late.requests.length, 0);
});

test('兩個回呼同時到：只有一個換得到', async () => {
  const s = place();
  const state = s.state(await s.begin());
  const got = await Promise.all([s.setup.finish({ code: CODE, state }), s.setup.finish({ code: CODE, state })]);
  assert.equal(got.filter((r) => r.status === 200).length, 1);
  assert.equal(s.stored.length, 1);
});

test('已經設定過：頁面、開始、回呼一律拒絕，什麼都不改', async () => {
  const s = place({ app: { id: 1, slug: 'old' } });
  for (const r of [await s.setup.open(), await s.begin(), await s.setup.finish({ code: CODE, state: 'x'.repeat(43) })]) assert.equal(r.status, 409);
  assert.equal(s.requests.length + s.stored.length, 0);
  assert.deepEqual(s.db.data.get('collector/app'), { id: 1, slug: 'old' });
});

test('不是這個組織的、權限跟清單不一樣、GitHub 說不行：不存', async () => {
  for (const made of [reply(201, { ...MADE, owner: { login: '別人' } }), reply(201, { ...MADE, permissions: { ...PERMISSIONS, workflows: 'write' } }), reply(404, { message: 'x' }), reply(201, { ...MADE, pem: '' })]) {
    const s = place({ made });
    const page = await s.setup.finish({ code: CODE, state: s.state(await s.begin()) });
    assert.equal(page.status, 502);
    assert.equal(s.stored.length, 0);
    assert.equal(s.db.data.has('collector/app'), false);
    assert.equal(leaks(s, [page]), false);
  }
});

test('一時連不上：同一個回呼裡自己再試，不用人重來', async () => {
  const s = place({ made: [new Error('連不上'), reply(502, null), reply(201, MADE)], addFails: 2 });
  const page = await s.setup.finish({ code: CODE, state: s.state(await s.begin()) });
  assert.equal(page.status, 200);
  assert.equal(s.requests.length, 3);
  assert.deepEqual(s.stored, [PEM]);
});

test('GitHub 說不行（4xx）就不重試', async () => {
  const s = place({ made: reply(404, {}) });
  await s.setup.finish({ code: CODE, state: s.state(await s.begin()) });
  assert.equal(s.requests.length, 1);
});

test('真的失敗：頁面上直接有「再試一次」，按了就能從頭來，不用清狀態也不用新連結；沒有私鑰外露', async () => {
  const s = place({ addFails: 3 });
  const state = s.state(await s.begin());
  const page = await s.setup.finish({ code: CODE, state });
  assert.equal(page.status, 502);
  assert.equal(s.db.data.has('collector/app'), false);
  assert.ok(s.logs.some((l) => l.startsWith('ERROR')));
  assert.equal(leaks(s, [page]), false);
  assert.match(page.html, /action="https:\/\/asia-east1-asnmessenger\.cloudfunctions\.net\/consoleAppSetup"/);
  assert.doesNotMatch(page.html, /\.submit\(\)/);

  assert.equal((await s.setup.finish({ code: CODE, state })).status, 403); 
  const again = page.html.match(/name="code" value="([\w-]+)"/)[1];
  assert.equal(JSON.stringify([...s.db.data]).includes(again), false);
  const go = await s.begin(again);
  assert.equal(go.status, 200);
  assert.equal((await s.begin(again)).status, 403);
  assert.equal((await s.setup.finish({ code: CODE, state: s.state(go) })).status, 200);
  assert.deepEqual(s.stored, [PEM]);
});

test('每一步都等到最久才失敗：還是在函式被停掉之前回「再試一次」，按了能從頭來', async () => {
  const s = place({ made: [new Error('逾時'), new Error('逾時'), reply(201, MADE)], addFails: 2 });
  const state = s.state(await s.begin());
  const { get, set, swap } = s.db;
  const slow = (work) => async (...args) => {
    s.clock += DB_WAIT_MS;
    return work(...args);
  };
  let late = null; 
  Object.assign(s.db, {
    get: slow(get),
    swap: slow(swap),
    set: slow(async (path, value) => {
      if (path === 'collector/app' && value) {
        late = value;
        throw new Error('資料庫太久沒回應');
      }
      if (late) await set('collector/app', late); 
      late = null;
      return set(path, value);
    }),
  });
  s.wait = { github: EXCHANGE_MS, secret: SECRET_WAIT_MS };
  const began = s.clock;
  const page = await s.setup.finish({ code: CODE, state });
  assert.equal(page.status, 502);
  assert.match(page.html, /再試一次/);
  const took = (s.clock - began) / 1000;
  assert.ok(took > 150 && took <= SETUP_LIMIT_S - 30, `最久 ${took} 秒`);
  assert.doesNotMatch(readFileSync(new URL('../cloud/index.mjs', import.meta.url), 'utf8'), /onRequest|invoker/, '設定好之後，線上不留任何不用登入就打得開的頁面');

  Object.assign(s.db, { get, set, swap });
  assert.equal((await s.begin(page.html.match(/name="code" value="([\w-]+)"/)[1])).status, 200);
});

test('打開連結不會自動送出：要人按按鈕，掃描信件的程式打開也用不掉', async () => {
  const { html } = await place().setup.open();
  assert.match(html, /<button>/);
  assert.doesNotMatch(html, /\.submit\(\)|\.click\(\)|fetch|requestSubmit/);
});

test('頁面：不准被嵌、不留快取、只准送去該去的地方', async () => {
  const s = place();
  const open = await s.setup.open();
  const go = await s.begin();
  for (const r of [open, go]) {
    assert.equal(r.headers['Cache-Control'], 'no-store');
    assert.equal(r.headers['Referrer-Policy'], 'no-referrer');
    assert.match(r.headers['Content-Security-Policy'], /default-src 'none'.*frame-ancestors 'none'/);
  }
  assert.match(open.headers['Content-Security-Policy'], /form-action 'self'/);
  assert.match(go.headers['Content-Security-Policy'], /form-action https:\/\/github\.com/);
});
