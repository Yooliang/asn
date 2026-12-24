import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeter } from '../collector/queries.mjs';
import { reviewProblems } from '../collector/pack-rules.mjs';
import { pass, pr, say, sha, vouchFor } from '../test-helpers/pack-world.mjs';

const MINUTE = 60_000;
const NOON = Date.UTC(2026, 11, 12, 12);
const head = sha(1);
const good = (login = '自己人') => [pass(head, 'asn甲', 1, login), pass(head, 'asn乙', 2, login)];

function desk({ roles = { 自己人: 'write' }, ...over } = {}) {
  const d = { clock: 0, asked: [], logs: [] };
  const rest = async (_, path) => {
    const login = decodeURIComponent(path.split('/').at(-2));
    d.asked.push({ login, at: d.clock });
    return { status: 200, data: { permission: roles[login] ?? 'none' } };
  };
  d.vouch = vouchFor({ rest, now: () => NOON + d.clock, log: (level, msg) => d.logs.push(`${level} ${msg}`), ...over });
  d.times = (login) => d.asked.filter((a) => a.login === login).length;
  return d;
}

const flood = (count) =>
  Array.from({ length: Math.ceil(count / 50) }, (_, i) =>
    pr(100 + i, { head, label: null, comments: Array.from({ length: Math.min(50, count - i * 50) }, (_, k) => say(`${head}：退回`, 3, `外人${i * 50 + k}`)) }),
  );

test('一堆外人留言：一小時最多問 60 個外人，不丟錯；沒問到的那幾張先不合，記一行', async () => {
  const d = desk();
  let out;
  for (let i = 0; i < 60; i += 1) {
    out = await d.vouch(flood(300));
    d.clock += MINUTE;
  }
  assert.equal(d.asked.length, 60);
  const missed = out.filter((p) => p.comments.nodes.some((c) => !d.times(c.author.login)));
  assert.ok(missed.length >= 5);
  for (const p of missed) assert.deepEqual(reviewProblems(p), ['還在確認留言的人是不是自己人，或留言還沒看完']);
  assert.equal(d.logs.length, 1);
  assert.match(d.logs[0], /^ERROR .*上限/);
});

test('外人把次數用完之後：有寫入權的人到期照樣每 10 分鐘重問，他簽的一直算數', async () => {
  const d = desk();
  const mine = pr(11, { head, label: null, comments: good() });
  await d.vouch([mine]);
  for (let i = 1; i <= 180; i += 1) {
    d.clock = i * MINUTE;
    const out = (await d.vouch([...flood(1000), mine])).at(-1);
    assert.equal(out.unsure, false, `第 ${i} 分鐘`);
    assert.equal(out.comments.nodes.every((c) => c.canWrite), true);
  }
  assert.equal(d.times('自己人'), 19);
  const within = (to) => d.asked.filter((a) => a.at > (to - 60) * MINUTE && a.at <= to * MINUTE).length;
  assert.ok(Math.max(...Array.from({ length: 180 }, (_, i) => within(i))) <= 120);
});

test('自己人很多、總次數也用完：到期沒問到的當還沒認完，不沿用舊的答案', async () => {
  const names = Array.from({ length: 30 }, (_, i) => `自己人${i}`);
  const d = desk({ roles: Object.fromEntries(names.map((n) => [n, 'write'])) });
  const prs = names.map((n, i) => pr(200 + i, { head, label: null, comments: good(n) }));
  let out;
  for (let i = 0; i < 59; i += 1) {
    out = await d.vouch(prs);
    d.clock += MINUTE;
  }
  assert.equal(d.asked.length, 120);
  assert.ok(out.some((p) => p.unsure));
  for (const p of out.filter((x) => x.unsure)) assert.ok(p.comments.nodes.every((c) => !c.canWrite));
});

test('沒問過的排在說過沒有的前面：新來的自己人不會一直輪不到', async () => {
  const d = desk();
  const mine = pr(11, { head, label: null, comments: good() });
  for (let i = 0; i < 130; i += 1) {
    await d.vouch([...flood(100), mine]);
    d.clock += MINUTE;
  }
  assert.ok(d.times('自己人') > 0);
});

test('整支程式的額度快用完：先不問外人，把額度留給看板；自己人照問', async () => {
  const meter = createMeter({ quota: { core: { limit: 5000, left: 45, reset: 2 * MINUTE } }, now: () => MINUTE });
  assert.equal(meter.spare('core'), 25);
  assert.equal(meter.spare('graphql'), Infinity);
  let left = Infinity;
  const d = desk({ spare: () => left });
  const mine = pr(11, { head, label: null, comments: good() });
  await d.vouch([mine]);
  left = 0;
  d.clock = 10 * MINUTE;
  const [a, b] = await d.vouch([...flood(5), mine]);
  assert.equal(d.asked.length, 2);
  assert.equal(a.unsure, true);
  assert.equal(b.unsure, false);
});
