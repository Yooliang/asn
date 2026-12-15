import test from 'node:test';
import assert from 'node:assert/strict';
import { createSecrets } from '../cloud/google.mjs';
import { createDb } from '../cloud/db.mjs';

function firebase(value) {
  const f = { value, asked: [] };
  f.ref = () => ({
    get: async () => ({ val: () => f.value }),
    transaction: async (fn) => {
      for (const seen of f.value === null ? [null] : [null, f.value]) {
        f.asked.push(seen);
        const next = fn(seen);
        if (next === undefined) return { committed: false };
        if (seen === f.value) {
          f.value = next;
          return { committed: true };
        }
      }
      return { committed: false };
    },
  });
  return f;
}

test('讀了再改：第一次拿到的 null 不當真，以伺服器上的為準', async () => {
  const f = firebase('甲');
  assert.equal(await createDb(f).swap('x', (held) => (held === '甲' ? '乙' : undefined)), true);
  assert.equal(f.value, '乙');
  assert.deepEqual(f.asked, [null, '甲']);
});

test('不符合就不改；本來就沒有東西時，不改不會被說成有改', async () => {
  const held = firebase('別人的');
  assert.equal(await createDb(held).swap('x', (v) => (v === null ? '我的' : undefined)), false);
  assert.equal(held.value, '別人的');
  const empty = firebase(null);
  assert.equal(await createDb(empty).swap('x', () => undefined), false);
  assert.equal(empty.value, null);
  assert.equal(await createDb(empty).swap('x', () => '我的'), true);
});


const google = (handle) => {
  const seen = [];
  const fetch = async (url, options) => {
    seen.push({ url, ...options });
    if (url.startsWith('http://metadata')) return { ok: true, status: 200, json: async () => ({ access_token: 'ME' }) };
    const [status, data] = handle(url, options);
    return { ok: status < 300, status, json: async () => data };
  };
  return { seen, secrets: createSecrets({ fetch }) };
};

test('私鑰：存進去、讀出來都只碰這一個，用函式自己的身分', async () => {
  const { seen, secrets } = google((url) => (url.endsWith(':access') ? [200, { payload: { data: Buffer.from('內容').toString('base64') } }] : [200, {}]));
  assert.equal(await secrets.read(), '內容');
  await secrets.add('內容');
  const asked = seen.filter((s) => !s.url.startsWith('http://metadata'));
  assert.ok(asked.every((s) => s.url.startsWith('https://secretmanager.googleapis.com/v1/projects/asnmessenger/secrets/asn-console-github-app') && s.headers.Authorization === 'Bearer ME'));
  assert.equal(Buffer.from(JSON.parse(asked[1].body).payload.data, 'base64').toString(), '內容');
});

test('私鑰存取失敗：錯誤裡只有狀態碼', async () => {
  const { secrets } = google(() => [403, null]);
  await assert.rejects(secrets.add('機密內容'), (e) => /403/.test(e.message) && !e.message.includes('機密'));
  await assert.rejects(secrets.read(), /403/);
  assert.equal(await secrets.ready(), false);
  assert.equal(await google(() => [200, { permissions: ['secretmanager.versions.add'] }]).secrets.ready(), true);
});
