import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const UI = new URL('../../ui/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, UI), 'utf8').replace(/\r\n/g, '\n')
const cssRules = css => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ sels: m[1].split(',').map(s => s.trim()), body: m[2].trim() }))
const mentionsSeg = r => r.sels.some(s => /\.asn-icon-seg|\.asn-iseg/.test(s))
const WIDE_RULES = [
  '.asn-icon-seg',
  '.asn-icon-seg .asn-iseg',
  '.asn-icon-seg .asn-iseg .lic',
  '.asn-icon-seg .asn-iseg:focus-visible',
  '.asn-icon-seg .asn-iseg.is-on',
]
const HEAD = {
  box: '.m-head .asn-icon-seg',
  btn: '.m-head .asn-icon-seg .asn-iseg',
  sep: '.m-head .asn-icon-seg .asn-iseg + .asn-iseg',
  focus: '.m-head .asn-icon-seg .asn-iseg:focus-visible',
  on: '.m-head .asn-icon-seg .asn-iseg.is-on',
}
const rulesOf = () => cssRules(read('parts/quota-wall.css'))
const only = sel => {
  const hit = rulesOf().filter(r => r.sels.length === 1 && r.sels[0] === sel)
  assert.equal(hit.length, 1, `${sel} 要剛好一條規則`)
  return hit[0].body
}
const decls = body => body.split(';').map(d => d.trim()).filter(Boolean)

function allCssFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = new URL(e.name + (e.isDirectory() ? '/' : ''), dir)
    if (e.isDirectory()) allCssFiles(p, out)
    else if (e.name.endsWith('.css')) out.push(p)
  }
  return out
}

test('#5857 窄版帳號頁頂列：清單／方格在左、設備／帳號在右', () => {
  const html = read('pages/list/list.html')
  const start = html.indexOf('<asn-phone-head v-else-if="narrowSet.seg"')
  assert.ok(start >= 0, '前提：窄版帳號頁頂列還在')
  const head = html.slice(start, html.indexOf('</asn-phone-head>', start))
  const toggle = head.indexOf('<asn-account-view-toggle')
  const tabs = head.indexOf('<asn-acct-tabs')
  assert.ok(toggle >= 0 && tabs >= 0, '前提：兩組切換都在頂列右槽')
  assert.ok(toggle < tabs, '清單／方格在前（左），設備／帳號在後（右）')
  assert.match(head, /<asn-account-view-toggle v-if="caps\.accountRoster !== false && narrowSet\.acctTab === 'accounts'"/, '清單／方格只在帳號分頁出現')
  assert.ok(!/<asn-acct-tabs[^>]*v-if/.test(head), '設備／帳號一直都在')
})

test('#5857 窄版頂列的清單／方格是一組切換：相連、共用外框、與設備／帳號同高，選中不改分隔線', () => {
  const box = decls(only(HEAD.box))
  for (const d of ['gap:0', 'margin:0', 'overflow:hidden', 'border:1px solid var(--line)', 'border-radius:var(--sp-2)', 'background:var(--panel-soft)']) {
    assert.ok(box.includes(d), `外框要有 ${d}`)
  }
  const btn = decls(only(HEAD.btn))
  for (const d of ['height:40px', 'min-height:40px', 'border:0', 'border-radius:0', 'background:transparent']) {
    assert.ok(btn.includes(d), `鈕要有 ${d}`)
  }
  assert.deepEqual(decls(only(HEAD.sep)), ['border-left:1px solid var(--line)'])
  assert.deepEqual(decls(only(HEAD.focus)), ['outline-offset:-2px'])
  assert.deepEqual(decls(only(HEAD.on)), ['background:var(--accent)', 'color:var(--panel)'])
})

test('#5857 窄版頂列的樣式規則順序：外框、鈕、分隔線、焦點框、選中', () => {
  const at = Object.values(HEAD).map(sel => rulesOf().findIndex(r => r.sels.length === 1 && r.sels[0] === sel))
  assert.ok(at.every(i => i >= 0), '五條規則都在')
  assert.deepEqual(at, [...at].sort((a, b) => a - b), '同權重的規則要照這個順序，選中才不會被分隔線蓋掉')
})

test('#5857 寬版的清單／方格不變：切換鈕的樣式只有原本五條，其餘一律掛在 .m-head 底下，且只出現在 quota-wall.css', () => {
  const mentioned = rulesOf().filter(mentionsSeg)
  const wide = mentioned.filter(r => r.sels.some(s => !s.startsWith('.m-head ')))
  assert.deepEqual(wide.map(r => r.sels.join(',')), WIDE_RULES, '不掛 .m-head 的只有原本五條')
  const base = Object.fromEntries(wide.map(r => [r.sels[0], decls(r.body)]))
  assert.ok(base['.asn-icon-seg'].includes('gap:var(--sp-1)'), '寬版兩鈕之間仍有縫隙')
  assert.ok(base['.asn-icon-seg .asn-iseg'].includes('border:1px solid var(--line)') && base['.asn-icon-seg .asn-iseg'].includes('border-radius:var(--sp-2)'), '寬版兩鈕仍各自有框、有圓角')
  const others = allCssFiles(UI).filter(u => !u.pathname.endsWith('/parts/quota-wall.css') && /asn-icon-seg|asn-iseg/.test(fs.readFileSync(u, 'utf8')))
  assert.deepEqual(others.map(u => u.pathname), [], '別的樣式檔不提切換鈕')
})
