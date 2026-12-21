import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PACKS_PER_RELEASE } from '../collector/pack-rule.mjs';
import { bumped, compareTags, createRelease, EVERY_MS, floorOf, newestTag, PER_PAGE, UNKNOWN_FILE } from '../collector/release.mjs';

const MIN = 60_000;
const tag = (name, oid) => ({ name, target: { oid } });
const subject = (n, name = 'auto-1') => ({ commit: { message: `Merge pull request #${n} from Yooliang/pack/${name}\n\n合併包` } });
const member = (n, title) => ({ commit: { message: `Merge pull request #${n}: ${title}\n\nCo-Authored-By: x`, parents: { nodes: [{ oid: 'a' }, { oid: `h${n}` }] } } });
const plainCommit = { commit: { message: '修東西', parents: { nodes: [{ oid: 'a' }] } } };
const packNode = (number, paths, members = [member(number * 10, `甲${number}`), plainCommit], totalCount = paths.length) => ({
  number,
  files: { totalCount, nodes: paths.map((path) => ({ path })) },
  commits: { nodes: members },
});

function fake({ tags = [tag('v0.3.55', 'aaa')], floor = '0.0.0', pages = [[]], packs = {}, fail = false } = {}) {
  const asked = [];
  const github = {
    graphql: async (query) => {
      asked.push(query);
      if (fail) throw new Error('連不上');
      if (query.includes('refs/tags/')) return { repository: { refs: { nodes: tags }, line: { text: JSON.stringify({ floor }) } } };
      const out = {};
      for (const [n, node] of Object.entries(packs)) if (query.includes(`p${n}:`)) out[`p${n}`] = node;
      return { repository: out };
    },
    rest: async (method, route) => {
      asked.push(route);
      const page = Number(route.match(/&page=(\d+)/)[1]);
      return { status: 200, data: { commits: pages[page - 1] ?? [] } };
    },
  };
  const errors = [];
  return { read: createRelease({ github, log: (_, msg) => errors.push(msg) }), asked, errors };
}

test('版號：只認 v 加三段數字，挑最大的，不被 android、linux 的標籤干擾', () => {
  const nodes = [tag('android-v0.9.9', 'x'), tag('v0.3.9', 'b'), tag('v0.3.55', 'c'), tag('linux-v1.0.0', 'y'), tag('v0.3.100', 'd'), tag('v1.2', 'z')];
  assert.deepEqual(newestTag(nodes), { name: 'v0.3.100', oid: 'd' });
  assert.equal(compareTags('v0.3.55', 'v0.3.9') > 0, true);
  assert.equal(newestTag([tag('android-v0.1.1', 'x')]), null);
  assert.equal(newestTag([{ name: 'v0.3.1', target: { oid: 'tagobj', target: { oid: 'commit' } } }]).oid, 'commit');
});

test('下一版號：最新加 0.0.1；版本線下限比最新還高就從下限起算', () => {
  assert.equal(bumped('v0.3.55', '0.3.0'), '0.3.56');
  assert.equal(bumped('v0.3.55', '0.4.0'), '0.4.1');
  assert.equal(bumped('v0.4.0', '0.4.0'), '0.4.1');
  assert.equal(bumped('v0.3.99', '0.3.0'), '0.3.100');
  assert.throws(() => floorOf('{"floor":"0.4"}'), /讀不懂/);
  assert.throws(() => floorOf(null), /讀不懂/);
});

test('發版進度：目前版號、下一版號、每個合併包的成員；只改測試與文件的包標成不算', async () => {
  const { read } = fake({
    pages: [[plainCommit, subject(101), subject(102, 'auto-2')]],
    packs: { 101: packNode(101, ['app/ui/a.mjs', 'docs/x.md']), 102: packNode(102, ['app/test/a.test.mjs', 'docs/y.md', 'ci/z.mjs', '.github/workflows/w.yml']) },
  });
  const got = await read(0);
  assert.deepEqual(got, {
    tag: 'v0.3.55',
    version: '0.3.55',
    next: '0.3.56',
    need: PACKS_PER_RELEASE,
    packs: [
      { n: 101, counts: true, prs: [{ n: 1010, title: '甲101' }] },
      { n: 102, counts: false, prs: [{ n: 1020, title: '甲102' }] },
    ],
    at: 0,
  });
  assert.equal(PACKS_PER_RELEASE, 5);
});

test('發版進度：檔案多到沒讀完就當算數，不會被誤判成只有測試與文件', async () => {
  const { read } = fake({ pages: [[subject(101)]], packs: { 101: packNode(101, ['docs/a.md'], undefined, 250) } });
  assert.equal((await read(0)).packs[0].counts, true);
  assert.ok(UNKNOWN_FILE.length > 0);
});

test('發版進度：上一版之後沒有包時是空清單；提交超過一頁會翻頁讀完', async () => {
  const empty = fake({ pages: [[plainCommit]] });
  assert.deepEqual((await empty.read(0)).packs, []);
  assert.equal(empty.asked.filter((q) => q.includes('packs') || q.includes('pullRequest')).length, 0);

  const full = Array.from({ length: PER_PAGE }, () => plainCommit);
  const paged = fake({ pages: [full, [subject(101)]], packs: { 101: packNode(101, ['app/a.mjs']) } });
  assert.deepEqual((await paged.read(0)).packs.map((p) => p.n), [101]);
  assert.equal(paged.asked.filter((q) => q.includes('/compare/')).length, 2);
});

test('發版進度：5 分鐘內不重讀；讀不到沿用上次的並寫 log，不會每輪重試', async () => {
  const ok = fake({ pages: [[subject(101)]], packs: { 101: packNode(101, ['app/a.mjs']) } });
  const first = await ok.read(0);
  const calls = ok.asked.length;
  assert.equal(await ok.read(EVERY_MS - 1), first);
  assert.equal(ok.asked.length, calls);
  assert.equal((await ok.read(EVERY_MS)).at, EVERY_MS);

  const down = fake({ fail: true });
  assert.equal(await down.read(0), null);
  assert.equal(await down.read(MIN), null);
  assert.equal(down.asked.length, 1);
  assert.equal(down.errors.length, 1);
  assert.match(down.errors[0], /發版進度讀不到/);
});

test('發版進度：標籤裡找不到最新發版時回報錯誤而不是亂編版號', async () => {
  const { read, errors } = fake({ tags: [tag('android-v0.1.1', 'x')] });
  assert.equal(await read(0), null);
  assert.match(errors[0], /找不到最新的發版標籤/);
});

test('算數的規則只有一份：收集程式用 pack-rule 的 packCounts，自己不另寫判斷', () => {
  const source = readFileSync(new URL('../collector/release.mjs', import.meta.url), 'utf8');
  assert.match(source, /import \{ PACKS_PER_RELEASE, packCounts \} from '\.\/pack-rule\.mjs'/);
  assert.doesNotMatch(source, /isTestCiOrDoc|isDocOrCi|isTestPath|\.md\b/);
  assert.doesNotMatch(source, /PACKS_PER_RELEASE\s*=/);
});
