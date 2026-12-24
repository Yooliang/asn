import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CLOUD_SLOT_TEXT } from '../../ui/lib/account/account-roster.mjs'
import { AsnAccountCard } from '../../ui/parts/account-card.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const rule = (css, sel) => new RegExp(sel.replace(/\./g, '\\.') + '\\{([^}]*)\\}').exec(css)?.[1] ?? ''

test('#4114 雲端列放不下就換行：列可換行、名稱區最少留最長狀態標籤的寬、標籤不超出名稱區', () => {
  const css = read('ui/parts/account-card.css')
  assert.match(rule(css, '.asn-acct-cloud'), /flex-wrap:wrap/, '雲端列要能換行，鈕放不下就掉到下一行靠右')
  assert.doesNotMatch(rule(css, '.asn-acct-cloud'), /flex-wrap:nowrap/)
  const basis = /flex:1 1 calc\(var\(--fs-1\) \* ([\d.]+) \+ var\(--sp-2\) \* 2 \+ 2px\)/.exec(rule(css, '.asn-acct-cloud .asn-acct-devname'))
  assert.ok(basis, '雲端列名稱區要有自己的最小寬度基準')
  assert.ok(Number(basis[1]) >= [...CLOUD_SLOT_TEXT.offline].length, '名稱區基準要放得下最長的狀態標籤「已配對，目前離線」')
  assert.match(rule(css, '.asn-acct-cloudstate'), /padding:0 var\(--sp-2\);border:1px solid/, '標籤左右留白 --sp-2、外框 1px，跟上面加的一樣寬')
  assert.match(rule(css, '.asn-acct-devn .asn-acct-cloudname'), /max-width:calc\(100% - 8px - var\(--sp-2\)\)/, '名稱要讓出圓點 8px 與間隔 --sp-2，不把圓點擠到下一行')
  assert.match(rule(css, '.asn-acct-devn'), /gap:2px var\(--sp-2\)/)
  assert.match(rule(css, '.asn-acct-cloudstate'), /flex:none;max-width:100%/, '狀態標籤不被擠、也不超出名稱區壓到鈕')
  assert.match(rule(css, '.asn-acct-devn'), /flex-wrap:wrap/, '廠家名與狀態標籤同一行放不下時標籤換到下一行')
  assert.match(rule(css, '.asn-acct .asn-acct-cloudpartners'), /flex:none;margin-left:auto/, '加入夥伴鈕換行後仍靠右')
})

test('#4114 離線雲端列：代理名稱、離線圓點、加入夥伴鈕都在同一列結構裡', () => {
  const m = mountComponent(AsnAccountCard, { vendor: 'grok', acct: { account: 'me@example.test', plan: 'max', quota: {} }, rows: [], layout: 'stack', pairable: true, cloud: { node: 'C', label: '小真', online: false, text: CLOUD_SLOT_TEXT.offline } })
  try {
    const row = m.container.querySelector('.asn-acct-cloud.is-off')
    assert.equal(row.querySelector('.asn-acct-cloudname').textContent.trim(), '小真')
    assert.equal(row.querySelector('.asn-acct-clouddot').getAttribute('aria-label'), '已配對，目前離線')
    assert.equal(row.querySelector('.asn-acct-cloudpartners').textContent.trim(), '加入夥伴')
  } finally { m.unmount() }
})
