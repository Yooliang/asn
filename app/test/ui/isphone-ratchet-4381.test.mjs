import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveBaseRef, existsAt, showAt } from '../helpers/pr-base.mjs'

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const UI = path.join(APP, 'ui')
const GOLDEN = path.join(APP, 'test/golden/isphone-baseline.json')
const GOLDEN_GIT = 'app/test/golden/isphone-baseline.json'
const SKIP_TOP = new Set(['shells'])
const SKIP_ANY = new Set(['vendor', 'node_modules'])
const UPDATE = 'ASN_GOLDEN_UPDATE=1 node --test test/ui/isphone-ratchet-4381.test.mjs'

const countIsPhone = src => (src.match(/(?<![\w$])isPhone(?![\w$])/g) ?? []).length

const NAME = '[A-Za-z_$][\\w$]*'
const ALIAS_PATTERNS = [
  new RegExp(`(?<![\\w$])isPhone\\s+as\\s+(${NAME})`, 'g'),
  new RegExp(`\\b(?:const|let|var)\\s*\\{[^{}]*?(?<![\\w$])isPhone\\s*:\\s*(${NAME})[^{}]*\\}\\s*=`, 'g'),
  new RegExp(`\\{[^{}]*?(?<![\\w$])isPhone\\s*:\\s*(${NAME})[^{}]*\\}\\s*(?:=[^)]*)?\\)\\s*(?:=>|\\{)`, 'g'),
  new RegExp(`(?<![\\w$.=!<>])(${NAME})\\s*=(?!=)\\s*(?:!!?\\s*\\(?\\s*|Boolean\\s*\\(\\s*|\\(\\s*)?(?:[\\w$]+(?:\\?\\.|\\.)\\s*)*isPhone(?![\\w$])\\s*\\)?\\s*(?:(?:\\?\\?|\\|\\|)\\s*(?:false|true)\\s*)?(?=\\s*(?:[;,)\\n}]|$))`, 'g'),
]

function findAliases(src) {
  const found = []
  for (const re of ALIAS_PATTERNS) {
    for (const m of src.matchAll(re)) if (m[1] !== 'isPhone') found.push(m[1])
  }
  return found
}

function scanAliases(dir = UI, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) { if (!SKIP_ANY.has(e.name) && !(dir === UI && SKIP_TOP.has(e.name))) scanAliases(full, out); continue }
    if (!/\.(m?js|html)$/.test(e.name)) continue
    for (const name of findAliases(fs.readFileSync(full, 'utf8'))) out.push(`${path.relative(UI, full).split(path.sep).join('/')}：${name}`)
  }
  return out
}

function scan(dir = UI, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) { if (!SKIP_ANY.has(e.name) && !(dir === UI && SKIP_TOP.has(e.name))) scan(full, out); continue }
    if (!/\.(m?js|html)$/.test(e.name)) continue
    const n = countIsPhone(fs.readFileSync(full, 'utf8'))
    if (n > 0) out[path.relative(UI, full).split(path.sep).join('/')] = n
  }
  return out
}

const sorted = o => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
const now = sorted(scan())
let baseline = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))
if (process.env.ASN_GOLDEN_UPDATE === '1') {
  baseline = sorted(Object.fromEntries(Object.entries(baseline).map(([f, n]) => [f, Math.min(n, now[f] ?? 0)]).filter(([, n]) => n > 0)))
  fs.writeFileSync(GOLDEN, JSON.stringify(baseline, null, 2) + '\n')
}

test('#4381 前提：認得整字，不算 isPhoneNode／isPhoneDevice；掃得到畫面程式', () => {
  assert.equal(countIsPhone('isPhone; x.isPhone; { isPhone }; isPhoneNode; isPhoneDevice(); $isPhone; isPhone$'), 3)
  assert.ok(Object.keys(now).length >= 5, `只掃到 ${Object.keys(now).length} 個有 isPhone 的檔，掃描可能壞了`)
  assert.deepEqual(Object.keys(baseline), Object.keys(sorted(baseline)), '基準檔的檔名要排序')
  for (const [f, n] of Object.entries(baseline)) {
    assert.ok(fs.existsSync(path.join(UI, f)), `${f}：檔案不在了，請執行 ${UPDATE}`)
    assert.ok(Number.isInteger(n) && n > 0, `${f}：次數要是正整數`)
  }
})

test('#4381 只准減少：畫面程式不准新增 isPhone 分支，新檔不准有；要分平台請看能力表', () => {
  const worse = Object.entries(now).filter(([f, n]) => n > (baseline[f] ?? 0)).map(([f, n]) => `${f}：基準 ${baseline[f] ?? 0}，現在 ${n}`)
  assert.deepEqual(worse, [], `isPhone 變多了。改看能力表（caps），新能力三張表一起加：\n${worse.join('\n')}`)
})

test('#4381 減少了要更新基準，基準才會越變越短', () => {
  const better = Object.entries(baseline).filter(([f, n]) => (now[f] ?? 0) < n).map(([f, n]) => `${f}：基準 ${n}，現在 ${now[f] ?? 0}`)
  assert.deepEqual(better, [], `isPhone 變少了，請執行 ${UPDATE} 更新基準：\n${better.join('\n')}`)
})

test('#5007 前提：別名綁定抓得到，不誤傷傳參與不改名的解構', () => {
  const caught = [
    'const phone = isPhone',
    'let phone = shell.isPhone;',
    'var phone = (isPhone)',
    'const phone = !!isPhone',
    'const phone = !isPhone',
    'const phone = this.props.isPhone',
    'const phone = window.shell.isPhone',
    'const phone = isPhone ?? false',
    'const phone = isPhone || false',
    'const phone = Boolean(shell?.isPhone)',
    'phone = isPhone',
    'const a = 1, phone = isPhone',
    'const { isPhone: phone } = shell',
    'const { caps, isPhone: phone = false } = shell',
    'const f = ({ isPhone: phone }) => phone',
    'function f({ isPhone: phone }) { return phone }',
    "import { isPhone as phone } from './shell.mjs'",
    'export { isPhone as phone }',
  ]
  for (const src of caught) assert.deepEqual(findAliases(src), ['phone'], src)
  const allowed = [
    'const rows = build({ phone: isPhone })',
    'const { isPhone, caps } = shell',
    'const f = ({ isPhone = false }) => isPhone',
    'const wide = !isPhone && isOwnWindow(friend)',
    'const label = isPhone ? "phone" : "desktop"',
    'const node = isPhoneNode(node)',
    'if (phone === isPhone) go()',
    'const phone = isPhoneNode(node, opts)',
  ]
  for (const src of allowed) assert.deepEqual(findAliases(src), [], src)
})

test('#5007 不准把 isPhone 改名成別名繞過棘輪：直接用 isPhone，或改看能力表', () => {
  assert.deepEqual(scanAliases(), [], `isPhone 被改名成別名，棘輪就數不到後面的分支：\n${scanAliases().join('\n')}`)
})

test('#4381 基準檔只准刪不准加：每一筆都不比 PR base 上的大', t => {
  const base = resolveBaseRef(APP)
  if (base.skip) return t.skip(base.skip)
  if (!existsAt(APP, base.ref, GOLDEN_GIT)) return t.skip('PR base 上還沒有基準檔（第一次加入）')
  const old = JSON.parse(showAt(APP, base.ref, GOLDEN_GIT))
  const grew = Object.entries(baseline).filter(([f, n]) => n > (old[f] ?? 0)).map(([f, n]) => `${f}：base ${old[f] ?? 0}，這裡 ${n}`)
  assert.deepEqual(grew, [], `基準檔只准往下改：\n${grew.join('\n')}`)
})
