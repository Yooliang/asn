import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AsnHoverTip, TIP_ALIGNS } from '../../ui/lib/core/ui-kit.mjs'
import { UsageBar } from '../../ui/lib/usage/usage-bar.mjs'
import { stripSlashComments, stripHtmlComments } from '../helpers/name-key-strip.mjs'
import { ALLOW_CLASSES } from '../helpers/hint-classes-scan.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const UI = path.join(ROOT, 'ui')
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const kit = () => read('ui/themes/base/kit.css').replace(/\s+/g, ' ')

const SHARED = 'ui/lib/core/ui-kit.mjs'
export const SELF_MADE_TIPS = Object.freeze({ 'ui/lib/device/fp-mark.mjs': 1, 'ui/parts/account-card.mjs': 1 })
const TOOLTIP_ROLE = /\brole\s*=\s*["']tooltip["']|\brole\s*:\s*["'`]tooltip["'`]|:role\s*=\s*"[^"]*['`]tooltip['`]/g

const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? (['vendor', 'node_modules'].includes(e.name) ? [] : walk(path.join(dir, e.name))) : /\.(mjs|js|html)$/.test(e.name) ? [path.join(dir, e.name)] : [])

export const tooltipSites = (files = walk(UI).map(f => ({ rel: path.relative(ROOT, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }))) => {
  const out = {}
  for (const { rel, text } of files) {
    const code = rel.endsWith('.html') ? stripHtmlComments(text) : stripSlashComments(text, { htmlInStrings: true })
    const n = (code.match(TOOLTIP_ROLE) ?? []).length
    if (n) out[rel] = n
  }
  return out
}

test('#2724 共用停住提示 AsnHoverTip：role=tooltip、帶 id 給觸發元件的 aria-describedby 指、置中或右緣對齊兩種', () => {
  assert.deepEqual([...TIP_ALIGNS], ['center', 'end'])
  assert.match(AsnHoverTip.template, /role="tooltip"/)
  assert.match(AsnHoverTip.template, /:id="id"/)
  assert.match(AsnHoverTip.template, /\{\{ text \}\}/)
  assert.equal(AsnHoverTip.props.id.required, true)
  const cls = align => AsnHoverTip.setup({ align }).cls()
  assert.deepEqual(cls('center'), ['asn-hover-tip', 'at-center'])
  assert.deepEqual(cls('end'), ['asn-hover-tip', 'at-end'])
  assert.deepEqual(cls('left'), ['asn-hover-tip', 'at-center'])
  assert.equal(AsnHoverTip.props.align.validator('left'), false)
  assert.ok(ALLOW_CLASSES.has('asn-hover-tip'), '共用元件自己的 class 不算自刻的提示樣式')
})

test('#2724 共用停住提示的樣式：平常不顯示，觸發元件被滑鼠停住或鍵盤聚焦才出現；黑底圓角、箭頭朝下、不擋滑鼠；右緣對齊時框與箭頭都靠右', () => {
  const k = kit()
  assert.match(k, /--hover-tip-bg:#2b2f36/)
  assert.match(k, /\.asn-hover-host\{position:relative\}/)
  assert.match(k, /\.asn-hover-tip\{display:none;position:absolute;left:50%;bottom:calc\(100% \+ 8px\);transform:translateX\(-50%\);[^}]*border-radius:6px;background:var\(--hover-tip-bg\);[^}]*white-space:nowrap;[^}]*pointer-events:none\}/)
  assert.match(k, /\.asn-hover-tip::after\{[^}]*top:100%;left:50%;[^}]*border-top-color:var\(--hover-tip-bg\)\}/)
  assert.match(k, /\.asn-hover-tip\.at-end\{left:auto;right:0;transform:none\}/)
  assert.match(k, /\.asn-hover-tip\.at-end::after\{left:auto;right:10px;margin-left:0\}/)
  assert.match(k, /\.asn-hover-host:hover>\.asn-hover-tip,\.asn-hover-host:focus-within>\.asn-hover-tip\{display:block\}/)
})

test('#2724 用量列兩處停住提示走共用元件：壓縮次數置中、內容用量在條的右緣所以右緣對齊；手機不掛；自刻的 .usage-hover 已拿掉', () => {
  const t = UsageBar.template
  assert.equal(UsageBar.components.AsnHoverTip, AsnHoverTip)
  const tips = [...t.matchAll(/<asn-hover-tip [^>]*>/g)].map(m => m[0])
  assert.equal(tips.length, 2)
  assert.ok(tips.every(x => x.includes('v-if="!phone"')))
  assert.match(tips.find(x => x.includes("'-compact'")), /:text="view\.compact\.title"(?![^>]*align=)/)
  assert.match(tips.find(x => x.includes("'-ctx'")), /:text="view\.ctx\.title" align="end"/)
  assert.match(t, /usage-compact"[^>]*phone \? '' : 'asn-hover-host'/)
  assert.match(t, /usage-ctx"[^>]*phone \? '' : 'asn-hover-host'/)
  assert.doesNotMatch(t, /role="tooltip"|usage-hover/)
  for (const f of ['ui/themes/base/style.css', 'ui/themes/base/mobile.css', 'ui/themes/modern/modern.css', 'ui/themes/line/line.css']) assert.doesNotMatch(read(f), /usage-hover/, f)
})

test('#2724 守門：停住提示框（role=tooltip）只准由共用元件畫；現有兩處自刻的只准減少，換掉就從清單拿掉', () => {
  const sites = tooltipSites()
  assert.equal(sites[SHARED], 1, '共用元件裡那一處要掃得到（掃描失效就紅）')
  const { [SHARED]: _, ...others } = sites
  assert.deepEqual(others, SELF_MADE_TIPS, '新的停住提示請用 ui-kit.mjs 的 AsnHoverTip（觸發元件掛 asn-hover-host）；自刻的換掉了就把它從 SELF_MADE_TIPS 拿掉')
})

test('#2724 守門本身會紅：自刻的 role=tooltip 不管寫在樣板字串、h() 參數或 :role，都掃得到；註解裡的不算', () => {
  const run = (text, rel = 'ui/lib/x.mjs') => tooltipSites([{ rel, text }])
  assert.deepEqual(run('const t = `<span class="x" role="tooltip">a</span>`'), { 'ui/lib/x.mjs': 1 })
  assert.deepEqual(run("h('span', { class: 'y', role: 'tooltip' }, s)"), { 'ui/lib/x.mjs': 1 })
  assert.deepEqual(run('const t = `<i :role="on ? \'tooltip\' : null"></i>`'), { 'ui/lib/x.mjs': 1 })
  assert.deepEqual(run('<div role="tooltip"></div><!-- role="tooltip" -->', 'ui/pages/x.html'), { 'ui/pages/x.html': 1 })
  assert.deepEqual(run('// role="tooltip"\nconst a = 1'), {})
})
