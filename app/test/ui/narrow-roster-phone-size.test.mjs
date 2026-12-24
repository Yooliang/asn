import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const rd = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const ROW = ':root[data-input="touch"]'
const SCOPE = '.shell.narrow-frame .nsw-pg[data-page="partners"] .buddy'

const rules = css => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(m => ({ sel: m[1].trim(), body: m[2].trim() })).filter(r => r.sel.includes(SCOPE))
const decl = (r, prop) => new RegExp(`(?:^|;)${prop}:([^;]+)`).exec(r.body)?.[1]

test('手機窄版夥伴名單回到舊手機頁的大小：列高 60、名字 16、第二行 12（--fs-2）、頭像 38（現代 44），LINE 外觀本來就比較大不動', () => {
  const rs = rules(rd('parts/style-shell.css'))
  const find = (frag, prop) => rs.find(r => r.sel.includes(frag) && decl(r, prop) !== undefined)
  assert.equal(decl(find('', 'min-height'), 'min-height'), '60px')
  assert.equal(decl(find('.b-nick', 'font-size'), 'font-size'), 'var(--fs-4)')
  assert.equal(decl(find('.b-psm', 'font-size'), 'font-size'), 'var(--fs-2)')
  assert.equal(decl(rs.find(r => r.sel.includes('.dp.xs') && !r.sel.includes('modern') && r.body.includes('width')), 'width'), '38px')
  assert.equal(decl(rs.find(r => r.sel.includes('[data-skin="modern"]') && r.sel.includes('.dp.xs') && r.body.includes('width')), 'width'), '44px')
  const skinRules = rs.filter(r => /b-nick|b-psm|dp\.xs/.test(r.sel) && !r.sel.includes('[data-skin="modern"]'))
  assert.ok(skinRules.length >= 3 && skinRules.every(r => r.sel.includes(':not([data-skin="line"])')), 'LINE 外觀不套這幾條')
})

test('只影響手機 App：每一條都掛在觸控殼的 data-input="touch" 底下，電腦把視窗拉窄不跟著變大', () => {
  const rs = rules(rd('parts/style-shell.css'))
  assert.ok(rs.length >= 6)
  for (const r of rs) assert.ok(r.sel.startsWith(ROW), r.sel)
  assert.match(rd('shells/platform-attrs.mjs'), /ATTRS_ANDROID = Object\.freeze\(\{ input: 'touch'/)
  assert.match(rd('shells/platform-attrs.mjs'), /ATTRS_DESKTOP = Object\.freeze\(\{ input: 'pointer'/)
})

test('手機名單一列不低於 44px：規則的最小列高要夠，而且夥伴名單的列確實是這條規則管得到的 .buddy', () => {
  const rs = rules(rd('parts/style-shell.css'))
  const heights = rs.map(r => decl(r, 'min-height')).filter(Boolean).map(v => Number.parseFloat(v))
  assert.ok(heights.length > 0 && Math.min(...heights) >= 44, String(heights))
  const html = rd('pages/list/list.html')
  const page = html.slice(html.indexOf('data-page="partners"'))
  assert.match(page.slice(0, 20000), /<asn-roster-row /)
  assert.match(rd('parts/roster-row.mjs'), /const ROOT = \{ friend: 'buddy'/)
})
