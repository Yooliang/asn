// 守門：發版腳本裡同一條規則只准一個實作（開發紀律一.3-1、#3112）。畫面與後台的那一支是 one-copy-guard.test.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { compareVersions } from '../../../release/auto_publish_core.mjs'
import { latestTag } from '../../../release/platform_plan.mjs'

const DIR = fileURLToPath(new URL('../../../release/', import.meta.url))
const sources = fs.readdirSync(DIR).filter(f => f.endsWith('.mjs'))
  .map(file => ({ file, text: fs.readFileSync(`${DIR}${file}`, 'utf8') }))

const RULES = [
  {
    what: '版號比大小',
    // 自己宣告比較函式，或手寫「逐段比三個數字」的迴圈
    pattern: /function\s+(?:compareVersions|cmpVersion|cmp)\s*\(|(?:const|let)\s+(?:compareVersions|cmpVersion|cmp)\s*=\s*\(|i < 3; i\+\+\) if \(\w\[i\] !== \w\[i\]\)/g,
    copies: { 'auto_publish_core.mjs': 1 },
    use: '引用 release/auto_publish_core.mjs 的 compareVersions',
  },
  {
    what: '待貼通知的認領還有沒有效',
    pattern: /claimedBy !== null && [\w.]*claimedAt !== null/g,
    copies: { 'post_pending.mjs': 1 },
    use: '引用 release/post_pending.mjs 的 claimIsLive',
  },
]

const hitsOf = (list, pattern) => Object.fromEntries(list
  .map(({ file, text }) => [file, (text.match(pattern) ?? []).length])
  .filter(([, n]) => n > 0))

for (const { what, pattern, copies, use } of RULES) {
  test(`發版腳本只准一份：${what}`, () => {
    assert.deepEqual(hitsOf(sources, pattern), copies, `「${what}」的份數變了（左邊是現在、右邊是登記的）。新寫的副本改成：${use}。`)
  })
}

test('掃描沒瞎：認得收掉前的三種寫法', () => {
  assert.ok(sources.length > 20, `只掃到 ${sources.length} 個檔`)
  const [version, claim] = RULES.map(r => r.pattern)
  const count = (text, pattern) => hitsOf([{ file: 'x', text }], pattern).x ?? 0
  assert.equal(count('function cmpVersion(a, b) {', version), 1)
  assert.equal(count("const cmp = (a, b) => { const x = a.split('.')", version), 1)
  assert.equal(count('for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1', version), 1)
  assert.equal(count('export const compareVersions = sharedCompareVersions', version), 0)
  assert.equal(count('const claimLive = (x, now) => x.claimedBy !== null && x.claimedAt !== null', claim), 1)
})

test('最新標籤照版號數字挑，不是照字串', () => {
  const git = () => 'linux-v0.3.9\nlinux-v0.10.0\nlinux-v0.3.12\nlinux-vnext\n'
  assert.equal(latestTag(git, 'linux-v*'), 'linux-v0.10.0')
  assert.equal(compareVersions('0.3.12', '0.3.9') > 0, true)
})
