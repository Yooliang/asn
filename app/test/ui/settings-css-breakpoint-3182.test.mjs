import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { SINGLE_PANE_BELOW } from '../../ui/lib/roster/merge.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui')

// 設定頁自己的樣式檔（相對 app/ui）：整份都掃
const SETTINGS_CSS = ['parts/style-settings.css', 'parts/account-card.css', 'parts/about-panel.css', 'parts/update-panel.css']
// 其他樣式檔裡，@media 區塊內寫到這些類別就當設定頁的規則
const SETTINGS_SELECTOR = /\.(?:set-[a-z]|launch-|dv-|panel-pane|panel-h\b|cat-list|asn-acct|asn-about|upd-)/

const readCss = file => fs.readFileSync(path.join(UI, file), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
const allCss = dir => fs.readdirSync(path.join(UI, dir), { withFileTypes: true }).flatMap(e => {
  const rel = path.posix.join(dir, e.name)
  if (e.isDirectory()) return e.name === 'vendor' ? [] : allCss(rel)
  return e.name.endsWith('.css') ? [rel] : []
})

function widthMedia(css) {
  const out = []
  const re = /@media\s*([^{]*)\{/g
  for (let m; (m = re.exec(css));) {
    let depth = 1, i = re.lastIndex
    while (i < css.length && depth > 0) { if (css[i] === '{') depth++; else if (css[i] === '}') depth--; i++ }
    const body = css.slice(re.lastIndex, i - 1), cond = m[1].trim()
    for (const w of cond.matchAll(/\b(max|min)-width\s*:\s*([\d.]+)\s*(px|em|rem)\b/g)) out.push({ cond, kind: w[1], value: Number(w[2]), unit: w[3], body })
    for (const w of cond.matchAll(/\bwidth\s*(<=?|>=?)\s*([\d.]+)\s*(px|em|rem)\b/g)) out.push({ cond, kind: 'range', op: w[1], value: Number(w[2]), unit: w[3], body })
    for (const w of cond.matchAll(/([\d.]+)\s*(px|em|rem)\s*(<=?|>=?)\s*width\b/g)) out.push({ cond, kind: 'range', op: { '<': '>', '<=': '>=', '>': '<', '>=': '<=' }[w[3]], value: Number(w[1]), unit: w[2], body })
  }
  return out
}

const breakpointProblem = ({ kind, op, value, unit }) => {
  if (unit !== 'px') return `寬度斷點要用 px（跟窄版門檻 ${SINGLE_PANE_BELOW} 比），不能用 ${unit}`
  const narrowMax = SINGLE_PANE_BELOW - 1
  const ok = kind === 'max' ? value === narrowMax
    : kind === 'min' ? value === SINGLE_PANE_BELOW
    : (op === '<' && value === SINGLE_PANE_BELOW) || (op === '<=' && value === narrowMax)
      || (op === '>=' && value === SINGLE_PANE_BELOW) || (op === '>' && value === narrowMax)
  return ok ? '' : `寬度斷點 ${kind === 'range' ? `width ${op} ${value}px` : `${kind}-width:${value}px`} 跟窄版邊界對不上：窄版是寬度小於 ${SINGLE_PANE_BELOW}（max-width:${narrowMax}px 或 width < ${SINGLE_PANE_BELOW}px），寬版是 ${SINGLE_PANE_BELOW} 起（min-width:${SINGLE_PANE_BELOW}px 或 width >= ${SINGLE_PANE_BELOW}px）`
}

const problemsIn = (file, css, scope) => widthMedia(css)
  .filter(b => scope === 'file' || SETTINGS_SELECTOR.test(b.body))
  .map(b => ({ b, why: breakpointProblem(b) })).filter(x => x.why)
  .map(x => `${file}：@media ${x.b.cond} — ${x.why}`)

test('設定頁的樣式檔都在，掃得到斷點（掃描器沒有瞎掉）', () => {
  for (const f of SETTINGS_CSS) assert.ok(fs.existsSync(path.join(UI, f)), `${f} 不在了：改名或搬家要同步改這支測試的 SETTINGS_CSS`)
  const hits = widthMedia(readCss('parts/style-settings.css'))
  assert.ok(hits.some(h => h.kind === 'max' && h.value === SINGLE_PANE_BELOW - 1 && h.body.includes('.launch-cwd-add')), `style-settings.css 應該有「加入資料夾靠右」的 max-width:${SINGLE_PANE_BELOW - 1}px（${SINGLE_PANE_BELOW} 本身是寬版）`)
})

test('守門：設定頁自己的樣式檔，每個寬度斷點都是窄版門檻，不另開數字', () => {
  const problems = SETTINGS_CSS.flatMap(f => problemsIn(f, readCss(f), 'file'))
  assert.deepEqual(problems, [], `設定頁的寬度斷點要跟窄版門檻（lib/roster/merge.mjs 的 SINGLE_PANE_BELOW）同一條線，不要自己開數字：\n${problems.join('\n')}`)
})

test('守門：其他樣式檔裡寫到設定頁類別的 @media 區塊也一樣', () => {
  const files = allCss('.').filter(f => !SETTINGS_CSS.includes(f))
  assert.ok(files.length >= 8, `掃到的樣式檔太少（${files.length}）：資料夾改名了？`)
  const problems = files.flatMap(f => problemsIn(f, readCss(f), 'selector'))
  assert.deepEqual(problems, [], `設定頁的規則寫在別的樣式檔，斷點也要用窄版門檻：\n${problems.join('\n')}`)
})

test('還原驗證：舊的 560、邊界差 1px、em 單位都抓得到；正確邊界與無關的條件不會誤抓', () => {
  const bad = [
    '@media (max-width:560px){.launch-cwd-add{justify-content:flex-end}}',
    '@media (max-width: 600px) and (hover:none){.dv-set{gap:4px}}',
    '@media (min-width:560px){.launch-cwd-add{justify-content:flex-start}}',
    `@media (max-width:${SINGLE_PANE_BELOW}px){.launch-cwd-add{justify-content:flex-end}}`,
    `@media (min-width:${SINGLE_PANE_BELOW + 1}px){.launch-cwd-add{justify-content:flex-start}}`,
    `@media (max-width:${SINGLE_PANE_BELOW - 1}px) and (min-width:400px){.set-card{padding:0}}`,
    '@media (max-width:32em){.launch-set{gap:4px}}',
    `@media (width < ${SINGLE_PANE_BELOW + 40}px){.launch-set{gap:4px}}`,
    `@media (${SINGLE_PANE_BELOW + 40}px > width){.launch-set{gap:4px}}`,
    `@media (width <= ${SINGLE_PANE_BELOW}px){.launch-set{gap:4px}}`,
    `@media (width > ${SINGLE_PANE_BELOW}px){.launch-set{gap:4px}}`,
    `@media (${SINGLE_PANE_BELOW}px >= width){.launch-set{gap:4px}}`,
    `@media (${SINGLE_PANE_BELOW - 1}px > width){.launch-set{gap:4px}}`,
  ]
  for (const css of bad) assert.notDeepEqual(problemsIn('x.css', css, 'file'), [], `應該抓到：${css}`)
  const good = [
    `@media (max-width:${SINGLE_PANE_BELOW - 1}px){.launch-cwd-add{justify-content:flex-end}}`,
    `@media (min-width:${SINGLE_PANE_BELOW}px){.launch-cwd-add{justify-content:flex-start}}`,
    `@media (width < ${SINGLE_PANE_BELOW}px) { .set-card { gap: 4px } }`,
    `@media (width <= ${SINGLE_PANE_BELOW - 1}px) { .set-card { gap: 4px } }`,
    `@media (width >= ${SINGLE_PANE_BELOW}px) { .set-card { gap: 8px } }`,
    `@media (width > ${SINGLE_PANE_BELOW - 1}px) { .set-card { gap: 8px } }`,
    `@media (${SINGLE_PANE_BELOW}px > width) { .set-card { gap: 4px } }`,
    `@media (${SINGLE_PANE_BELOW - 1}px >= width) { .set-card { gap: 4px } }`,
    `@media (${SINGLE_PANE_BELOW}px <= width) { .set-card { gap: 8px } }`,
    `@media (${SINGLE_PANE_BELOW - 1}px < width) { .set-card { gap: 8px } }`,
    '@media (forced-colors: active){.set-card{border:1px solid}}',
    '@media (prefers-reduced-motion:reduce){.asn-spin{animation:none}}',
    '@media (max-height:500px){.m-chat .m-term-keys{display:none}}',
    '/* @media (max-width:560px){.launch-cwd-add{}} 註解裡的不算 */ .a{b:c}',
  ]
  for (const css of good) assert.deepEqual(problemsIn('x.css', css.replace(/\/\*[\s\S]*?\*\//g, ''), 'file'), [], `不該誤抓：${css}`)
  assert.deepEqual(problemsIn('themes/base/group.css', '@media (min-width:560px){.gs-back{align-items:center}.gs-panel{border-radius:10px}}', 'selector'), [])
  assert.notDeepEqual(problemsIn('themes/x.css', '@media (min-width:560px){.dv-set{gap:4px}.gs-back{align-items:center}}', 'selector'), [])
})
