import test from 'node:test';
import assert from 'node:assert/strict';
import { mentionedIssues, parseReview, reviewerOf, shortTitle } from '../collector/lib.mjs';
import { jobInfo, splitShard } from '../collector/names.mjs';
import { packBody } from '../collector/pack-lib.mjs';
import { counts, mergeReview } from '../collector/pack-rules.mjs';

const MAX = 65_536; 
const QUARTER = MAX / 4;
const TIMES = 8; 
const FEW_MS = 5; 
const head = 'abcdef0123456789abcdef0123456789abcdef01';
const at = '2026-12-12T00:00:00Z';
const fill = (start, piece, end = '') => (max) => start + piece.repeat(Math.floor((max - start.length - end.length) / piece.length)) + end;
const verdict = `${head}：通過`;
const short = head.slice(0, 7);

const NASTY = {
  井號換行: fill(`${verdict}\n`, '#\n'),
  空白換行: fill(`${verdict}\n`, ' \n', 'x'),
  引用換行: fill(`${verdict}\n`, '> \n'),
  一整行井號: fill(`${verdict}\n`, '#', '審'),
  審查後面一堆換行: fill(`${verdict}\n審查`, '\n', 'x'),
  很多行審查: fill(`${verdict}\n`, '審查\n', 'x'),
  很多行審查加空白: fill(`${verdict}\n`, '審查 （ \n', 'x'),
  很多行席次: fill(`${verdict}\n`, '一審（a\n', 'x'),
  一行很多席次: fill(`${verdict}\n`, '一審（', 'x'),
  一行很多數字: fill(`${verdict}\n#`, '1', 'x'),
  名字很長: fill(`${verdict}\n審查者：`, 'a'),
  結論那行很多席次: fill(verdict, '一審（'),
  結論那行很多括號: fill(verdict, '（a，'),
  結論那行括號很長: fill(`${verdict}（`, 'a', '，一審'),
  結論那行一堆空白: fill(`${verdict}（`, ' ', 'x'),
  碼後面一堆空白: fill(head, ' ', '退x'),
  短碼後面一堆空白: fill(short, ' ', '退x'),
  短碼後面一堆空白與冒號: fill(`${short} `, ' :', '退x'),
  短碼接很長的碼: fill(short, 'a', ' 退x'),
  前面一堆空白: fill('', ' \n', verdict),
};

function took(work, text) {
  const began = process.hrtime.bigint();
  work(text);
  return Number(process.hrtime.bigint() - began) / 1e6;
}

const TRIES = 8;
function staysQuick(name, make, work) {
  const [short, long] = [make(QUARTER), make(MAX)];
  let small = Infinity;
  let big = Infinity;
  for (let i = 0; i < TRIES; i += 1) {
    small = Math.min(small, took(work, short));
    big = Math.min(big, took(work, long));
    if (big <= FEW_MS || big <= small * TIMES) return;
  }
  assert.fail(`${name}：字多 4 倍，從 ${small.toFixed(2)} 變 ${big.toFixed(2)} 毫秒`);
}

test('64KB 的惡意留言：每一種看一則，時間都只跟著字數長', () => {
  const comment = (body) => ({ body, createdAt: at, canWrite: true, author: { __typename: 'User', login: 'a' } });
  const works = { 看結論: (b) => parseReview(comment(b)), 認署名: reviewerOf, 算不算: (b) => counts(comment(b), head), 整段判: (b) => mergeReview([comment(b)], head) };
  for (const [name, make] of Object.entries(NASTY)) {
    assert.ok(make(MAX).length > MAX - 20 && make(MAX).length <= MAX, name);
    for (const [what, work] of Object.entries(works)) staysQuick(`${name}／${what}`, make, work);
  }
});

test('PR 說明很長、一堆沒收尾的註解：一樣很快，註解照樣拿掉', () => {
  for (const piece of ['<!--', '<!-- -', '<!---->', ' 只改一邊 ', '* ', '只改一邊：\n']) staysQuick(piece, fill('', piece), (body) => packBody([{ n: 1, head, title: 't', body, closes: [] }]));
  const sides = (body) => packBody([{ n: 1, head, title: 't', body, closes: [] }]).match(/^只改一邊：(.*)$/m)?.[1];
  assert.equal(sides('<!-- 只改一邊：範例 <!-- 裡面 -->\n只改一邊：<!-- 說明 -->手機沒有這頁'), '#1 手機沒有這頁');
  assert.equal(sides('<!-->\n只改一邊：假的\n-->\n只改一邊：真的'), '#1 真的');
  assert.equal(sides('只改一邊：有寫\n<!-- 沒收尾'), '#1 有寫');
});

test('檢查名與標題很長：先截短再比，一樣很快；平常的長度不受影響', () => {
  const long = { 空白: fill('', ' ', 'x'), 左括號: fill('', '('), 樣板: fill('', ' (${{', '\nx'), 數字: fill('', '1', 'x'), 單號: fill('', '(#1', 'x'), 類別: fill('feat', ' ', 'x'), 斜線: fill('', 'a/', 'x'), 名字: fill('', 'a') };
  const works = { 第幾份: splitShard, 檢查名: (t) => jobInfo('x', t), 標題: shortTitle, 單號: mentionedIssues };
  for (const [name, make] of Object.entries(long)) for (const [what, work] of Object.entries(works)) staysQuick(`${name}／${what}`, make, work);
  const title = `fix(ui): ${'長'.repeat(230)} #1234 (#99)`;
  assert.equal(shortTitle(title), `${'長'.repeat(230)} #1234`);
  assert.deepEqual(mentionedIssues(title), [1234, 99]);
  assert.deepEqual(splitShard(`${'長'.repeat(250)} (2/4)`), { base: '長'.repeat(250), shard: '2/4' });
});
