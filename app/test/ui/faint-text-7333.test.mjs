import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const css = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
const ruleOf = (text, selector) => text.split('\n').map(l => l.trim()).filter(l => l.startsWith(`${selector}{`)).map(l => l.slice(selector.length + 1, l.indexOf('}'))).join(';')
const varOf = (text, name) => new RegExp(`${name}:(#[0-9a-f]{6})`, 'i').exec(text)?.[1]
const light = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
const contrast = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
const SKINS = { aero: 'themes/base/shared-look.css', modern: 'themes/modern/modern.css', line: 'themes/line/line.css' }

const has = (file, selector, prop, value) => assert.ok(ruleOf(css(file), selector).split(';').includes(`${prop}:${value}`), `${file} 的 ${selector} 要寫 ${prop}:${value}`)

test('#7333 名單狀態字、叫醒順序、已讀人數都用外觀自己的文字顏色，不寫死淺灰', () => {
  has('themes/base/shared-look.css', '.b-st', 'color', 'var(--muted)')
  for (const s of ['.wake-arrow', '.read-n', '.wake-tag.off']) has('themes/base/group.css', s, 'color', 'var(--muted)')
  has('themes/base/group.css', '.wake-tag', 'color', 'var(--fg)')
  has('themes/base/group.css', '.read-n.all', 'color', 'var(--msg-st-read,#1f7ad6)')
})

test('#7333 不會被叫醒的那個夥伴只有框線，跟會被叫醒的分得出來', () => {
  has('themes/base/group.css', '.wake-tag.off', 'background', 'none')
  assert.match(ruleOf(css('themes/base/group.css'), '.wake-tag.off'), /box-shadow:inset 0 0 0 1px/)
})

test('#7333 三套外觀的次要文字在各自的底色上對比都到 4.5', () => {
  for (const [skin, file] of Object.entries(SKINS)) {
    const text = css(file), muted = varOf(text, '--muted'), panel = varOf(text, '--panel')
    assert.ok(contrast(muted, panel) >= 4.5, `${skin}：${muted} 在 ${panel} 上只有 ${contrast(muted, panel).toFixed(2)}`)
  }
  const line = css(SKINS.line), ink = varOf(line, '--line-bg-ink'), blue = varOf(line, '--line-bg')
  assert.ok(contrast(ink, blue) >= 4.5)
  has(SKINS.line, ':root[data-skin="line"] .msgs', '--muted', 'var(--line-bg-ink)')
  has(SKINS.line, ':root[data-skin="line"] .m-chathead,:root[data-skin="line"] .m-chathead.is-busy,:root[data-skin="line"] .m-chathead.is-offline', '--muted', 'var(--line-bg-ink)')
  const win = varOf(ruleOf(line, ':root[data-skin="line"] #app.win .msgs:where(:not(.m-chat *))'), '--muted')
  assert.ok(contrast(win, varOf(line, '--panel')) >= 4.5, `LINE 電腦版對話區：${win}`)
})

test('#7333 訊息時間不再打折變淡，送達的勾與離線夥伴的名字讀得清楚', () => {
  assert.doesNotMatch(ruleOf(css('themes/base/style.css'), '.msg .who time'), /opacity/)
  for (const file of [SKINS.modern, SKINS.line]) assert.ok(contrast(varOf(css(file), '--msg-st-muted'), varOf(css(file), '--panel')) >= 4.5, file)
  const offline = css('themes/shared/skin-common.css').split('\n').filter(l => /plate\.is-offline \.(mbar|m-plate)-sub\{color:/.test(l))
  assert.equal(offline.length, 2)
  for (const l of offline) assert.match(l, /\{color:var\(--muted\)\}$/)
})

test('#7333 調整列表寬度那條線寬度是 0，鍵盤停住時要畫在看得到的把手上', () => {
  const shell = css('parts/style-shell.css')
  assert.match(ruleOf(shell, '.list-pane-drag::after'), /width:8px/)
  assert.match(ruleOf(css('themes/base/shared-look.css'), '.list-pane-drag:focus-visible::after'), /background:var\(--accent\)/)
})
