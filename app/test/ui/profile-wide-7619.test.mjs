import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const css = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
const rule = (text, selector) => text.split('\n').find(l => l.startsWith(`${selector}{`))?.slice(selector.length) ?? ''

test('個人頁三塊在寬版也有排版：自己排直的、留間距，大頭貼沒有按鈕的灰底', () => {
  const s = css('parts/style-settings.css')
  assert.match(rule(s, '.m-card-av,:where(.m-card).m-form'), /display:flex;flex-direction:column;gap:var\(--sp-2\);padding:var\(--sp-2\) 0/)
  assert.match(rule(s, '.m-av-big'), /border:0;padding:0/)
  assert.match(rule(css('themes/base/style.css'), '.m-av-big'), /background:none/)
  assert.match(rule(s, ':where(.m-card).m-form label'), /display:flex;flex-direction:column/)
})

test('現代、清新外觀寬版：有外框的那三塊裡面留白、跟別塊一樣寬；窄版不套', () => {
  const s = css('themes/shared/skin-common.css')
  const sel = ['modern', 'line'].map(k => `:root[data-skin="${k}"] :not(.m-set-detail)>.panel-set>.m-card`).join(',')
  assert.match(rule(s, sel), /margin-inline:0;padding:var\(--sp-4\)/)
  const base = ['modern', 'line'].map(k => `:root[data-skin="${k}"] .m-card`).join(',')
  assert.ok(s.indexOf(`${sel}{`) > s.indexOf(`${base}{`))
})

test('設備詳情選中的分頁：現代、清新用自己的主色，不是復古的藍色漸層', () => {
  const sel = ['modern', 'line'].map(k => `:root[data-skin="${k}"] .dv-tabs .asn-btn[aria-pressed="true"]`).join(',')
  const r = rule(css('themes/shared/skin-common.css'), sel)
  assert.match(r, /background:color-mix\(in srgb,var\(--accent\) 16%,var\(--panel\)\);color:var\(--accent\);box-shadow:none/)
})
