import test from 'node:test';
import assert from 'node:assert/strict';
import { createPeople } from '../collector/people.mjs';
import { reviewProblems } from '../collector/pack-rules.mjs';
import { BODIES, OVERVIEW, packQuery } from '../collector/queries.mjs';
import { cloudWorld, T0 } from '../test-helpers/cloud-world.mjs';
import { createShelf, full, M0, overview, pass, pr, roleOf, say, sha, world } from '../test-helpers/pack-world.mjs';

const MINUTE = 60_000;
const FULL = 65_536;
const head = sha(1);
const good = () => [pass(head, 'asn甲', 1), pass(head, 'asn乙', 2)];
const BOT = { __typename: 'Bot', login: 'bot' };
const WAIT = ['還在確認留言的人是不是自己人，或留言還沒看完'];
const errors = (logs) => logs.filter((l) => l.startsWith('ERROR'));

function desk(over = {}) {
  const d = { clock: T0, asked: [], logs: [], broken: () => false, shelf: createShelf() };
  const graphql = async (query, { ids }) => {
    assert.equal(query, BODIES);
    d.asked.push(ids);
    if (d.broken(ids)) throw new Error('連不上');
    return d.shelf.read({ ids });
  };
  const rest = async (_, path) => ({ status: 200, data: { permission: roleOf(decodeURIComponent(path.split('/').at(-2))) } });
  const vouch = createPeople({ rest, graphql, now: () => d.clock, log: (level, msg) => d.logs.push(`${level} ${msg}`), ...over });
  d.vouch = (prs) => vouch(prs.map(d.shelf.list));
  return d;
}
const many = (count, make) => Array.from({ length: Math.ceil(count / 50) }, (_, i) => pr(100 + i, { head, label: null, comments: Array.from({ length: Math.min(50, count - i * 50) }, (_, k) => make(i * 50 + k)) }));

test('兩個清單查詢都不拿留言的內文', () => {
  for (const query of [OVERVIEW, packQuery([11])]) {
    const said = [...query.matchAll(/comments\(last:60\)\{(?:totalCount )?nodes\{([^{}]*)/g)];
    assert.equal(said.length, 1);
    assert.doesNotMatch(said[0][1], /body/i);
    assert.match(said[0][1], /\bid\b.*updatedAt/);
  }
});

test('外人灌 64KB 的留言：內文一則都不抓；自己人與認不出是誰的才抓', async () => {
  const d = desk();
  const flood = Array.from({ length: 5 }, (_, i) => say(`${head}：退回${'長'.repeat(FULL - 50)}`, 3, `外人${i}`));
  const [out] = await d.vouch([pr(11, { head, comments: [...good(), ...flood, { ...say('自動留言', 4), author: BOT }] })]);
  assert.deepEqual(d.asked.map((ids) => ids.length), [2, 1]);
  assert.equal(out.unsure, false);
  assert.deepEqual(reviewProblems(out), []);
  assert.ok(out.comments.nodes.filter((c) => c.author.login.startsWith('外人')).every((c) => c.body === '' && !c.canWrite));
});

test('抓過的記著不重抓；改過的重抓，通過改成退回馬上算', async () => {
  const d = desk();
  const said = { id: 'c1', ...pass(head, 'asn甲', 1) };
  const ask = async (c) => (await d.vouch([pr(11, { head, comments: [...good(), c] })]))[0];
  assert.deepEqual(reviewProblems(await ask(said)), []);
  d.clock += MINUTE;
  await ask(said);
  assert.equal(d.asked.length, 1);
  const back = { ...said, body: `${head}：退回\n審查者：asn甲`, updatedAt: new Date(d.clock - MINUTE / 2).toISOString() };
  assert.deepEqual(reviewProblems(await ask(back)), ['有沒解決的退回']);
  assert.deepEqual(d.asked[1], ['c1']);
});

test('剛寫完就改、改過的時間看起來一樣：太新的不記著，下一次還是看得到改過的', async () => {
  const d = desk();
  const now = new Date(d.clock).toISOString();
  const said = { id: 'c1', ...pass(head, 'asn丙', 1), createdAt: now, updatedAt: now };
  const ask = async (c) => (await d.vouch([pr(11, { head, comments: [...good(), c] })]))[0];
  assert.deepEqual(reviewProblems(await ask(said)), []);
  d.clock += MINUTE;
  assert.deepEqual(reviewProblems(await ask({ ...said, body: `${head}：退回\n審查者：asn丙` })), ['有沒解決的退回']);
});

test('一次最多 50 則、一輪最多 4 次：沒抓完的當還沒看完，下一輪接著抓，不丟錯', async () => {
  const d = desk();
  const prs = [...many(300, (i) => say(`聊天 ${i}`, 3)), pr(11, { head, comments: [...good(), say(`${head}：退回\n審查者：asn丙`, 3)] })];
  const first = await d.vouch(prs);
  assert.deepEqual(d.asked.map((ids) => ids.length), [50, 50, 50, 50]);
  assert.deepEqual(reviewProblems(first.at(-1)), WAIT);
  assert.equal(errors(d.logs).length, 1);
  assert.match(d.logs[0], /103 則留言的內文/);
  d.clock += MINUTE;
  const second = await d.vouch(prs);
  assert.deepEqual(d.asked.map((ids) => ids.length), [50, 50, 50, 50, 50, 50, 3]);
  assert.deepEqual(reviewProblems(second.at(-1)), ['有沒解決的退回']);
});

test('抓不到、或抓的時候那則剛好不見：當還沒看完，不當作沒有退回；認不出是誰的抓不到，不拖累別張', async () => {
  const d = desk();
  const ghost = pr(11, { head, comments: [...good(), { ...say(`${head}：退回`, 3), author: null }] });
  const mine = pr(21, { head });
  d.broken = (ids) => ids.length === 1;
  const [a, b] = await d.vouch([ghost, mine]);
  assert.deepEqual(reviewProblems(a), WAIT);
  assert.deepEqual(reviewProblems(b), []);
  assert.match(errors(d.logs)[0], /1 則.*連不上/);

  const gone = desk();
  gone.shelf.bodies.set = () => {};
  const [c] = await gone.vouch([mine]);
  assert.equal(c.unsure, true);
  assert.ok(c.comments.nodes.every((x) => !x.canWrite));
});

test('已刪除的帳號灌一堆 64KB：記著的有上限，那幾張先不合；自己人的照樣看得到', async () => {
  const d = desk();
  const ghosts = many(600, (i) => ({ ...say(String(i).padEnd(FULL, '長'), 3), author: null }));
  for (let i = 0; i < 20; i += 1) {
    const out = await d.vouch([...ghosts, pr(11, { head, comments: [...good(), say(`第 ${i} 則`, 4 + i)] })]);
    assert.deepEqual(reviewProblems(out.at(-1)), [], `第 ${i} 輪`);
    assert.ok(out.slice(0, -1).some((p) => p.unsure));
    d.clock += MINUTE;
  }
  const chars = d.asked.flat().reduce((sum, id) => sum + d.shelf.bodies.get(id).length, 0);
  assert.ok(chars < 6_000_000, `抓了 ${chars} 字`);
});

test('有寫入權的人寫的也有總量上限：滿了就不再抓，沒看到的先不合', async () => {
  const d = desk();
  const prs = many(400, (i) => say(String(i).padEnd(FULL, '長'), 3));
  for (let i = 0; i < 3; i += 1) {
    assert.ok((await d.vouch(prs)).some((p) => p.unsure));
    d.clock += MINUTE;
  }
  assert.equal(d.asked.flat().length, 200);
});


test('內文抓不到：看板照送、簽核當零席；合併包不動手；抓得到之後自己接著做', async () => {
  const c = cloudWorld({ pack: 'on', prs: full(), failOn: (m, q) => m === 'QUERY' && q === BODIES && c.broken });
  c.broken = true;
  const tick = c.boot();
  assert.equal(await tick(), 'done');
  assert.deepEqual(c.db.data.get('console').prs.map((p) => [p.n, p.seats]), [11, 12, 13, 14, 15].map((n) => [n, 0]));
  assert.equal(c.changed().length, 0);
  assert.ok(errors(c.logs).some((l) => l.includes('內文')));
  c.broken = false;
  c.later(5);
  await tick();
  assert.deepEqual(c.db.data.get('console').prs.map((p) => p.seats), [2, 2, 2, 2, 2]);
  assert.equal(c.packState().prs.length, 5);
});

test('包全綠、正要合的時候多了一則抓不到內文的留言：先不合，也不作廢；看得到是退回才作廢', async () => {
  const w = world({ failOn: (m, q) => m === 'QUERY' && q === BODIES && w.broken });
  const p = w.boot();
  await p.round(overview(full()));
  const back = pr(11, { comments: [...good(), say(`${head}：退回\n審查者：asn丙`, 3)] });
  const now = overview([...full({ 11: back }), w.packNode()]);
  w.broken = true;
  await p.round(now);
  assert.equal(w.main, M0);
  assert.equal(w.pulls.get(3701).state, 'open');
  w.broken = false;
  await p.round(now);
  assert.equal(w.main, M0);
  assert.equal(w.pulls.get(3701).state, 'closed');
});

test('每分鐘都有一則新留言：一小時只多花 60 次左右抓內文，整支程式不會到上限', async () => {
  const runs = [{ id: 1, name: 'ASN Node 測試', event: 'push', status: 'in_progress', head_branch: 'main', head_sha: M0, created_at: new Date(T0).toISOString(), updated_at: new Date(T0).toISOString(), check_suite_node_id: 's', pull_requests: [] }];
  const c = cloudWorld({ pack: 'plan', runs });
  const tick = c.boot();
  const said = [];
  for (let i = 0; i < 60; i += 1) {
    said.push({ ...say(`第 ${i} 則`, 3), createdAt: new Date(c.clock - 10_000).toISOString() });
    c.prs = [pr(11, { head, comments: [...good(), ...said.slice(-50)] }), pr(12)];
    assert.equal(await tick(), 'done');
    c.later(1);
  }
  const bodies = c.requests.filter((r) => r.body?.query === BODIES).length;
  assert.ok(bodies >= 60 && bodies <= 62, `抓了 ${bodies} 次`);
  assert.ok(c.requests.length < 560, `一共 ${c.requests.length} 次`);
  assert.deepEqual(errors(c.logs), []);
});
