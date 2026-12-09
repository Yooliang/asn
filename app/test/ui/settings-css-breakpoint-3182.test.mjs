// 設定頁的 CSS 寬度斷點不得另開數字（階段 3b，#3182）：窄版門檻只有一個，lib/roster/merge.mjs 的 SINGLE_PANE_BELOW（現在是 520）。
// 以前 style-settings.css 自己開了 560，電腦窗在 521～560 寬時設定頁的樣式跟窄版判斷對不上。
// 這支掃設定相關的樣式檔：每個 @media 的寬度條件，數字都得是門檻本身（max-width）或門檻加 1（min-width，是 max-width 的另一邊）。
// 範圍：設定頁自己的樣式檔（SETTINGS_CSS）整份都掃；其他樣式檔只掃「裡面寫到設定頁類別」的 @media 區塊（例如外觀主題檔順手寫了設定頁的規則）。
// 不碰跟設定頁無關的斷點（例如群組頁 themes/base/group.css 的 560，屬階段 3c）。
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

// 一個樣式檔裡所有 @media 的寬度條件：回 [{ cond, kind: 'max'|'min', value, unit, body }]（body＝那個 @media 的整個區塊）
function widthMedia(css) {
  const out = []
  const re = /@media\s*([^{]*)\{/g
  for (let m; (m = re.exec(css));) {
    let depth = 1, i = re.lastIndex
    while (i < css.length && depth > 0) { if (css[i] === '{') depth++; else if (css[i] === '}') depth--; i++ }
    const body = css.slice(re.lastIndex, i - 1), cond = m[1].trim()
    // (max-width:520px)、(min-width: 521px)；範圍寫法 (width < 520px)／(width >= 520px)／(520px > width) 任何比較符號，數字都要是門檻本身（跟程式裡的 width < 門檻 同一條線）
    for (const w of cond.matchAll(/\b(max|min)-width\s*:\s*([\d.]+)\s*(px|em|rem)\b/g)) out.push({ cond, kind: w[1], value: Number(w[2]), unit: w[3], body })
    for (const w of cond.matchAll(/\bwidth\s*(?:<=?|>=?)\s*([\d.]+)\s*(px|em|rem)\b/g)) out.push({ cond, kind: 'range', value: Number(w[1]), unit: w[2], body })
    for (const w of cond.matchAll(/([\d.]+)\s*(px|em|rem)\s*(?:<=?|>=?)\s*width\b/g)) out.push({ cond, kind: 'range', value: Number(w[1]), unit: w[2], body })
  }
  return out
}

// 這個斷點合不合規：只准 px；max-width 與範圍寫法的數字是門檻、min-width 是門檻加 1（max-width 的另一邊）
const breakpointProblem = ({ kind, value, unit }) => {
  if (unit !== 'px') return `寬度斷點要用 px（跟窄版門檻 ${SINGLE_PANE_BELOW} 比），不能用 ${unit}`
  const want = kind === 'min' ? SINGLE_PANE_BELOW + 1 : SINGLE_PANE_BELOW
  return value === want ? '' : `${kind === 'range' ? '範圍寫法' : `${kind}-width`}的數字是 ${value}px，應該是 ${want}px（窄版門檻 SINGLE_PANE_BELOW＝${SINGLE_PANE_BELOW}）`
}

const problemsIn = (file, css, scope) => widthMedia(css)
  .filter(b => scope === 'file' || SETTINGS_SELECTOR.test(b.body))
  .map(b => ({ b, why: breakpointProblem(b) })).filter(x => x.why)
  .map(x => `${file}：@media ${x.b.cond} — ${x.why}`)

test('設定頁的樣式檔都在，掃得到斷點（掃描器沒有瞎掉）', () => {
  for (const f of SETTINGS_CSS) assert.ok(fs.existsSync(path.join(UI, f)), `${f} 不在了：改名或搬家要同步改這支測試的 SETTINGS_CSS`)
  const hits = widthMedia(readCss('parts/style-settings.css'))
  assert.ok(hits.some(h => h.kind === 'max' && h.value === SINGLE_PANE_BELOW && h.body.includes('.launch-cwd-add')), `style-settings.css 應該有「加入資料夾靠右」的 max-width:${SINGLE_PANE_BELOW}px`)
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

test('還原驗證：舊的 560、別的數字、em 單位、min-width 寫錯都抓得到；門檻本身與另一邊、無關的條件不會誤抓', () => {
  const bad = [
    '@media (max-width:560px){.launch-cwd-add{justify-content:flex-end}}',
    '@media (max-width: 600px) and (hover:none){.dv-set{gap:4px}}',
    '@media (min-width:560px){.launch-cwd-add{justify-content:flex-start}}',
    `@media (max-width:${SINGLE_PANE_BELOW}px) and (min-width:400px){.set-card{padding:0}}`,
    '@media (max-width:32em){.launch-set{gap:4px}}',
    `@media (width < ${SINGLE_PANE_BELOW + 40}px){.launch-set{gap:4px}}`,
    `@media (${SINGLE_PANE_BELOW + 40}px > width){.launch-set{gap:4px}}`,
    `@media (width >= ${SINGLE_PANE_BELOW + 1}px){.launch-set{gap:4px}}`,
  ]
  for (const css of bad) assert.notDeepEqual(problemsIn('x.css', css, 'file'), [], `應該抓到：${css}`)
  const good = [
    `@media (max-width:${SINGLE_PANE_BELOW}px){.launch-cwd-add{justify-content:flex-end}}`,
    `@media (min-width:${SINGLE_PANE_BELOW + 1}px){.launch-cwd-add{justify-content:flex-start}}`,
    `@media (width < ${SINGLE_PANE_BELOW}px) { .set-card { gap: 4px } }`,
    `@media (width >= ${SINGLE_PANE_BELOW}px) { .set-card { gap: 8px } }`,
    '@media (forced-colors: active){.set-card{border:1px solid}}',
    '@media (prefers-reduced-motion:reduce){.asn-spin{animation:none}}',
    '@media (max-height:500px){.m-chat .m-term-keys{display:none}}',
    '/* @media (max-width:560px){.launch-cwd-add{}} 註解裡的不算 */ .a{b:c}',
  ]
  for (const css of good) assert.deepEqual(problemsIn('x.css', css.replace(/\/\*[\s\S]*?\*\//g, ''), 'file'), [], `不該誤抓：${css}`)
  // 非設定頁的規則：只掃設定頁類別，群組頁的 560（階段 3c）不算
  assert.deepEqual(problemsIn('themes/base/group.css', '@media (min-width:560px){.gs-back{align-items:center}.gs-panel{border-radius:10px}}', 'selector'), [])
  assert.notDeepEqual(problemsIn('themes/x.css', '@media (min-width:560px){.dv-set{gap:4px}.gs-back{align-items:center}}', 'selector'), [])
})
