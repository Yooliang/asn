// 守門：同一條規則只准一個實作，已知的副本只准減少（開發紀律一.3-1、#2616）。寫法同 supabase/functions/_shared/one_copy_test.ts。
// 只收「看寫法就認得準」的規則。認不準的不收（例如各種 3 分鐘門檻是不相干的事），那些靠唯一出口表與一審。
// 別處已經守著的不重複：電腦端名字規則在 bridge/name_gate.rs、系統通知判斷用共用案例、後台各出口在 one_copy_test.ts。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hasCjk } from '../../ui/lib/notice/plain-errors.mjs'
import { uniqueStrings } from '../../ui/lib/core/value.mjs'
import { isAiMember } from '../../ui/lib/rooms/groups.mjs'

const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const ROOTS = ['app/ui', 'supabase/functions', 'plugins']
const SOURCE = /\.(mjs|js|ts|html)$/
const NOT_SOURCE = /(^|\/)(node_modules|vendor|test|tests)\/|\.test\.(mjs|js|ts)$|_test(kit)?\.ts$/
/** 基本中文字區，寫字面或寫跳脫碼都算 */
const HAN = String.raw`(?:一-鿿|\\u4[eE]00-\\u9[fF]{3})`

const RULES = [
  {
    what: '夥伴名字規則（畫面、後台、pi 擴充各一份）',
    pattern: new RegExp(`A-Za-z0-9${HAN}`, 'g'),
    copies: { 'app/ui/lib/mobile/mobile-launch.mjs': 2, 'plugins/pi/inbox.mjs': 2, 'supabase/functions/_shared/launch.ts': 2 },
    use: '畫面引用 mobile-launch.mjs 的 NAME_RE，後台引用 launch.ts 的 LAUNCH_NAME_RE',
  },
  {
    what: '「這段字是不是中文」',
    pattern: new RegExp(String.raw`\/\[${HAN}\]\/`, 'g'),
    copies: { 'app/ui/lib/notice/plain-errors.mjs': 1 },
    use: '引用 app/ui/lib/notice/plain-errors.mjs 的 hasCjk',
  },
  {
    what: '「群組成員是不是 AI」',
    pattern: /member_kind\s*===?\s*['"]ai['"]\s*\|\|/g,
    copies: { 'app/ui/lib/rooms/groups.mjs': 1 },
    use: '引用 app/ui/lib/rooms/groups.mjs 的 isAiMember',
  },
  {
    what: '「不重複的非空字串」',
    pattern: /\.filter\(\(?(\w+)\)? => typeof \1 === ['"]string['"] && \1\)\)\]/g,
    copies: { 'app/ui/lib/core/value.mjs': 1 },
    use: '引用 app/ui/lib/core/value.mjs 的 uniqueStrings',
  },
]

const sources = ROOTS.flatMap(root => fs.readdirSync(path.join(REPO, root), { recursive: true })
  .map(p => `${root}/${String(p).replaceAll('\\', '/')}`)
  .filter(p => SOURCE.test(p) && !NOT_SOURCE.test(p)))
  .map(file => ({ file, text: fs.readFileSync(path.join(REPO, file), 'utf8') }))

const hitsOf = (list, pattern) => Object.fromEntries(list
  .map(({ file, text }) => [file, (text.match(pattern) ?? []).length])
  .filter(([, n]) => n > 0))

for (const { what, pattern, copies, use } of RULES) {
  test(`只准這幾份：${what}`, () => {
    assert.deepEqual(hitsOf(sources, pattern), copies, [
      `「${what}」的份數變了（左邊是現在、右邊是登記的）。`,
      `如果是這次新寫的副本：改成呼叫本體——${use}。`,
      '如果只是補登記早就存在的、或收掉了一份：改這支測試裡的數字，並在 PR 說明寫明。',
    ].join('\n'))
  })
}

test('掃描沒瞎：掃得到夠多檔；字面與跳脫碼都認得；有開頭限定的是另一條規則、不算', () => {
  assert.ok(sources.length > 200, `只掃到 ${sources.length} 個檔`)
  const [name, cjk] = RULES.map(r => r.pattern)
  const count = (text, pattern) => hitsOf([{ file: 'x', text }], pattern).x ?? 0
  assert.equal(count('const ok = s => /[一-鿿]/.test(s)', cjk), 1)
  assert.equal(count(String.raw`const ok = s => /[一-鿿]/.test(s)`, cjk), 1)
  assert.equal(count('/^[一-鿿]/.test(s)', cjk), 0)
  assert.equal(count('/^[A-Za-z0-9一-鿿]{1,40}$/', name), 1)
  assert.equal(count(String.raw`/^[A-Za-z0-9一-鿿-]+$/`, name), 1)
})

test('掃描認得收掉前的寫法：成員是不是 AI、不重複的非空字串', () => {
  const [, , ai, unique] = RULES.map(r => r.pattern)
  const count = (text, pattern) => hitsOf([{ file: 'x', text }], pattern).x ?? 0
  assert.equal(count("const kind = m.member_kind === 'ai' || (m.member_kind !== 'human' && m.kind === 'ai') ? 'ai' : 'human'", ai), 1)
  assert.equal(count("const mine = m.member_kind === 'ai'", ai), 0)
  assert.equal(count("const all = [...new Set((Array.isArray(nodes) ? nodes : []).filter(n => typeof n === 'string' && n))]", unique), 1)
  assert.equal(count("[...new Set(r.codes.filter(c => typeof c === 'string' && Object.hasOwn(RISK_TEXT, c)))]", unique), 0)
})

test('「群組成員是不是 AI」：和原本各處寫的一樣', () => {
  const samples = [
    { member_kind: 'ai' }, { member_kind: 'human', kind: 'window' }, { kind: 'window' }, { kind: 'ai' },
    { kind: 'human' }, {}, { member_kind: 'other', kind: 'ai' },
  ]
  assert.deepEqual(samples.map(isAiMember), [true, false, true, true, false, false, true])
})

test('「不重複的非空字串」：順序照原本、濾掉非字串與空字串、不是陣列給空陣列', () => {
  assert.deepEqual(uniqueStrings(['b', 'a', 'b', '', 3, null, undefined, 'a', ' ']), ['b', 'a', ' '])
  assert.deepEqual([undefined, null, 'ab', 7, {}].map(uniqueStrings), [[], [], [], [], []])
})

test('「這段字是不是中文」：和原本各處寫的一樣，只看基本中文字區', () => {
  const samples = ['操作失敗', 'HTTP 403 中', 'abc', '', undefined, null, 12, '㐀', '，。', 'ア']
  assert.deepEqual(samples.map(hasCjk), [true, true, false, false, false, false, false, false, false, false])
})
