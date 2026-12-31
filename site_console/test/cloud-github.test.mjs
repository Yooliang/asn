import test from 'node:test';
import assert from 'node:assert/strict';
import { createVerify } from 'node:crypto';
import { appToken, createAppGithub } from '../cloud/github-app.mjs';
import { PERMISSIONS } from '../cloud/config.mjs';
import { createMeter, foldCalls, unfoldCalls } from '../collector/queries.mjs';
import { key, PEM, rate, reply, T0 } from '../test-helpers/cloud-world.mjs';

function net(answers) {
  const seen = [];
  const fetch = async (url, options) => {
    seen.push({ url, ...options, body: options.body && JSON.parse(options.body) });
    const a = answers[Math.min(seen.length, answers.length) - 1];
    if (a instanceof Error) throw a;
    return a;
  };
  return { seen, fetch };
}
const token = Object.assign(async () => 'T', { forget() {} });
const make = (answers, over = {}) => {
  const n = net(answers);
  return { ...n, github: createAppGithub({ fetch: n.fetch, token, meter: createMeter({ now: () => T0 }), now: () => T0, alive: () => {}, ...over }) };
};
const part = (jwt, i) => JSON.parse(Buffer.from(jwt.split('.')[i], 'base64url'));

test('讀寫：跟工作機那一份同樣的回法（狀態、內容、說不行時的理由）', async () => {
  const meter = createMeter({ now: () => T0 });
  const { seen, github } = make([reply(201, { sha: 'abc' }), reply(204), reply(409, { message: 'Merge conflict' }), reply(200, { data: { a: 1 } })], { meter });
  assert.deepEqual(await github.rest('POST', 'repos/x/y/merges', { head: '甲' }), { status: 201, data: { sha: 'abc' } });
  assert.equal(seen[0].url, 'https://api.github.com/repos/x/y/merges');
  assert.equal(seen[0].headers.Authorization, 'Bearer T');
  assert.deepEqual(seen[0].body, { head: '甲' });
  assert.deepEqual(await github.rest('DELETE', 'a'), { status: 204, data: null });
  assert.deepEqual(await github.rest('POST', 'a', {}), { status: 409, data: null, message: 'Merge conflict' });
  assert.deepEqual(await github.graphql('q', { x: 1 }), { a: 1 });
  assert.equal(meter.lastHour(), 4);
});

test('查詢有任何一部分看不到就整個當失敗，不拿半份資料去判斷', async () => {
  const { github } = make([reply(200, { data: { a: null }, errors: [{ message: 'Resource not accessible by integration' }] }), reply(502, null), new Error('逾時')]);
  await assert.rejects(github.graphql('q'), /not accessible/);
  await assert.rejects(github.graphql('q'), /502/);
  await assert.rejects(github.rest('GET', 'a'), /逾時/);
});

test('過了這一輪的期限：能讀，不能再動手', async () => {
  const { seen, github } = make([reply(200, {})], {
    alive: () => {
      throw new Error('這一輪太久了');
    },
  });
  await github.rest('GET', 'a');
  for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) await assert.rejects(github.rest(m, 'a'), /太久/);
  assert.equal(seen.length, 1);
});

test('等權杖等到過了期限：不送出去', async () => {
  let now = T0;
  const slow = Object.assign(
    async () => {
      now += 60_000;
      return 'T';
    },
    { forget() {} },
  );
  const { seen, github } = make([reply(200, {})], {
    token: slow,
    alive: () => {
      if (now > T0 + 30_000) throw new Error('這一輪太久了');
    },
  });
  await assert.rejects(github.rest('PUT', 'a'), /太久/);
  assert.equal(seen.length, 0);
});

test('額度：某一類用到 0 就不送出去，另一類照問；過了重置時間自己接著問', async () => {
  let now = T0;
  const reset = T0 + 600_000;
  const { seen, github } = make([reply(200, {}, rate('core', { left: 0, reset })), reply(200, { data: {} }, rate('graphql', { left: 4000, reset }))], { meter: createMeter({ now: () => now }) });
  await github.rest('GET', 'a');
  await assert.rejects(github.rest('GET', 'a'), /REST 額度用完了，20:10 恢復，先停/);
  assert.equal(seen.length, 1);
  await github.graphql('q');
  now = reset;
  await github.rest('GET', 'a');
  assert.equal(seen.length, 3);
});

test('GitHub 說問得太快（retry-after）：等到它說的時間才再問；沒有權限的 403 不算', async () => {
  let now = T0;
  const { seen, github } = make([reply(403, { message: 'Resource not accessible' }), reply(403, { message: 'You have exceeded a secondary rate limit' }, { 'retry-after': '120' }), reply(200, {})], { meter: createMeter({ now: () => now }) });
  await github.rest('GET', 'a');
  await github.rest('GET', 'a');
  await assert.rejects(github.rest('GET', 'a'), /問得太快/);
  assert.equal(seen.length, 2);
  now += 120_000;
  assert.equal((await github.rest('GET', 'a')).status, 200);
});

test('次數收成每分鐘一筆再展開，只會多算不會少算', () => {
  const calls = [T0, T0 + 1, T0 + 59_000, T0 + 60_000];
  const back = unfoldCalls(foldCalls(calls));
  assert.equal(back.length, 4);
  assert.ok(back.every((t, i) => t >= calls[i]));
  assert.deepEqual(foldCalls(back), foldCalls(calls));
});

test('安裝權杖：用私鑰簽、只要這一個儲存庫與列出來的權限、快到期才換新', async () => {
  let now = T0;
  const { seen, fetch } = net([
    reply(200, { id: 5 }),
    reply(201, { token: 'one', expires_at: new Date(T0 + 3600_000).toISOString(), repository_selection: 'selected' }),
    reply(200, { id: 6 }),
    reply(201, { token: 'two', expires_at: new Date(T0 + 7200_000).toISOString(), repository_selection: 'selected' }),
  ]);
  const get = appToken({ fetch, appId: 77, readPem: async () => PEM, meter: createMeter({ now: () => now }), now: () => now });
  assert.equal(await get(), 'one');
  assert.equal(await get(), 'one');
  assert.equal(seen[0].url, 'https://api.github.com/repos/Yooliang/asn/installation');
  assert.equal(seen[1].url, 'https://api.github.com/app/installations/5/access_tokens');
  assert.deepEqual(seen[1].body, { repositories: ['asn'], permissions: PERMISSIONS });

  const jwt = seen[0].headers.Authorization.replace('Bearer ', '');
  assert.ok(createVerify('RSA-SHA256').update(jwt.split('.').slice(0, 2).join('.')).verify(key.publicKey, jwt.split('.')[2], 'base64url'));
  assert.equal(part(jwt, 0).alg, 'RS256');
  assert.equal(part(jwt, 1).iss, '77');
  assert.ok(part(jwt, 1).exp - part(jwt, 1).iat <= 600);

  now = T0 + 56 * 60_000;
  assert.equal(await get(), 'two');
  assert.equal(seen[3].url, 'https://api.github.com/app/installations/6/access_tokens');
});

test('沒安裝、或裝到整個組織：不拿來用，講清楚原因', async () => {
  const make2 = (answers) => appToken({ ...net(answers), appId: 77, readPem: async () => PEM, meter: createMeter(), now: () => T0 });
  await assert.rejects(make2([reply(404, {})])(), /還沒安裝/);
  const wide = reply(201, { token: 'x', expires_at: new Date(T0 + 3600_000).toISOString(), repository_selection: 'all' });
  await assert.rejects(make2([reply(200, { id: 5 }), wide])(), /只裝/);
});

test('權杖被收回（401）：丟掉手上的，下一次重新要', async () => {
  let forgot = 0;
  const again = Object.assign(async () => 'T', {
    forget() {
      forgot += 1;
    },
  });
  const { github } = make([reply(401, { message: 'Bad credentials' })], { token: again });
  assert.equal((await github.rest('GET', 'a')).status, 401);
  await assert.rejects(github.graphql('q'), /401/);
  assert.equal(forgot, 2);
});

const HEAD = 'a'.repeat(40);
const signed = (login, __typename = 'User') => ({ id: login, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', author: { __typename, login } });
function signers(over) {
  const seen = { people: 0, bodies: 0 };
  const fetch = async (url, { body }) => {
    const asked = String(url).includes('/collaborators/');
    seen[asked ? 'people' : 'bodies'] += 1;
    return reply(200, asked ? { permission: 'write' } : { data: { nodes: JSON.parse(body).variables.ids.map((id) => ({ id, body: `${HEAD}：通過` })) } });
  };
  return { seen, github: make([], { fetch, ...over }).github };
}

test('認人：標記是成員的也要問；一輪最多問 10 個，問過的記著', async () => {
  const { seen, github } = signers();
  const again = { ...signed('u0'), id: 'u0 的第二則' };
  const nodes = [{ headRefOid: HEAD, comments: { nodes: [{ ...signed('a'), authorAssociation: 'MEMBER' }, { ...signed('x'), author: null }, signed('bot', 'Bot'), ...Array.from({ length: 15 }, (_, i) => signed(`u${i}`)), again] } }];
  const trusted = (list) => list[0].comments.nodes.filter((c) => c.canWrite).length;
  const first = await github.vouch(nodes);
  assert.deepEqual(seen, { people: 10, bodies: 2 });
  assert.equal(trusted(first), 11);
  assert.equal(first[0].unsure, true);
  assert.equal('canWrite' in nodes[0].comments.nodes[0], false);
  const second = await github.vouch(nodes);
  assert.equal(trusted(second), 17);
  assert.equal(second[0].unsure, false);
  assert.deepEqual(seen, { people: 16, bodies: 3 });
  await github.vouch(nodes);
  assert.deepEqual(seen, { people: 16, bodies: 3 });
});

test('這一小時的額度快用完：不認人、不抓內文，當還沒認完並記錯，不丟錯', async () => {
  const logs = [];
  const low = { limit: 5000, left: 20, reset: T0 + 600_000 };
  const { seen, github } = signers({ meter: createMeter({ quota: { graphql: low, core: low }, now: () => T0 }), log: (level, msg) => logs.push(`${level} ${msg}`) });
  const [a, b] = await github.vouch([{ headRefOid: HEAD, comments: { nodes: [signed('a')] } }, { headRefOid: HEAD, comments: { nodes: [signed('bot', 'Bot')] } }]);
  assert.deepEqual([a.unsure, b.unsure], [true, true]);
  assert.deepEqual(seen, { people: 0, bodies: 0 });
  assert.equal(logs.length, 2);
  assert.ok(logs.every((l) => l.startsWith('ERROR')));
});

test('認人時 GitHub 沒給答案：整個當失敗，不能當成路人（他留的可能是退回）', async () => {
  const { github } = make([reply(500, {})]);
  await assert.rejects(github.vouch([{ headRefOid: HEAD, comments: { nodes: [signed('a')] } }]), /認不出/);
});
