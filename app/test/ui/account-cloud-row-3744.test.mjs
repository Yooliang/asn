import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CLOUD_PAIR_VENDORS, CLOUD_VENDOR_NAME, cloudTitleOf } from '../../ui/lib/account/account-roster.mjs'
import { AsnAccountCard } from '../../ui/parts/account-card.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const rule = (css, sel) => new RegExp(`\\${sel}\\{([^}]*)\\}`).exec(css)?.[1] ?? ''
const mount = (vendor, over = {}) => mountComponent(AsnAccountCard, { vendor, acct: { account: 'me@example.test', plan: 'max', quota: {} }, rows: [{ node: 'W', label: '工作機', state: 'switch', look: 'switch', reason: '' }], layout: 'stack', pairable: true, ...over })

test('#3744 沒配對時雲端列第一行依廠家寫雲端產品名，六家都在同一份對照表，認不得的只寫雲端', () => {
  assert.deepEqual(CLOUD_VENDOR_NAME, { claude: 'Duet', codex: 'dots', gemini: 'Spark', grok: 'Grok Bot', minimax: 'MaxClaw', muse: 'Muse' })
  for (const [vendor, name] of Object.entries(CLOUD_VENDOR_NAME)) {
    assert.equal(cloudTitleOf(vendor), `雲端 ${name}`, vendor)
    const m = mount(vendor)
    try {
      const title = m.container.querySelector('.asn-acct-cloudtitle')
      if (title) assert.equal(title.textContent.trim(), `雲端 ${name}`, vendor)
      else assert.ok(!CLOUD_PAIR_VENDORS.includes(vendor), vendor)
    } finally { m.unmount() }
  }
  assert.equal(cloudTitleOf('unknown-vendor'), '雲端')
  assert.equal(cloudTitleOf(''), '雲端')
  assert.equal(cloudTitleOf(null), '雲端')
  assert.deepEqual(CLOUD_PAIR_VENDORS, ['claude', 'codex', 'gemini', 'grok', 'muse'], '#3835 補 muse、#1917 補 gemini')
})

test('#4251 已配對的雲端列直接寫代理名稱，連線狀態是小圓點，不寫「已連線」', () => {
  const empty = mount('claude')
  try {
    const row = empty.container.querySelector('.asn-acct-cloud')
    assert.ok(row.querySelector('.asn-acct-devname > .asn-acct-devn > .asn-acct-devlabel.asn-acct-cloudtitle'), '第一行照設備列名稱排法')
    assert.equal(row.querySelector('.asn-acct-devn > .asn-acct-cloudstate').textContent.trim(), '尚未配對')
    assertNoEl(row, '.asn-acct-cloudname', '沒配對不寫名字')
    assertNoEl(row, '.asn-acct-clouddot', '沒配對沒有圓點')
    assert.ok(row.querySelector('.asn-acct-cloudpair'), '沒配對有配對鈕')
  } finally { empty.unmount() }
  for (const [online, text, cls] of [[true, '已連線', 'is-on'], [false, '已配對，目前離線', 'is-off']]) {
    const m = mount('claude', { cloud: { node: 'C', label: '小真', online, text } })
    try {
      const row = m.container.querySelector('.asn-acct-cloud')
      assert.ok(row.classList.contains(cls))
      assert.equal(row.querySelector('.asn-acct-devn > .asn-acct-cloudname').textContent.trim(), '小真')
      assert.equal(row.querySelector('.asn-acct-devn > .asn-acct-clouddot').getAttribute('aria-label'), text)
      assert.ok(!row.textContent.includes(text), '狀態不寫成字')
      assert.equal(row.querySelector('.asn-acct-cloudpair').textContent.trim(), '再配一個', '#3835 已配對保留再配入口')
    } finally { m.unmount() }
  }
})

test('#3744 配對鈕靠右、與切換鈕同寬，放不下換行（#4114），長名字省略', () => {
  const m = mount('claude')
  try {
    const pair = m.container.querySelector('.asn-acct-cloudpair')
    const sw = m.container.querySelector('.dv-devbtn')
    assert.ok(pair.classList.contains('fixed') && sw.classList.contains('fixed'), '配對與切換都用固定寬鈕')
  } finally { m.unmount() }
  const css = read('ui/parts/account-card.css')
  assert.match(rule(css, '.asn-acct-cloud'), /flex-wrap:wrap/, '雲端列放不下就換行，標籤不壓鈕（#4114）')
  assert.match(css, /@container \(max-width: 340px\)\{\s*\.asn-acct-body\{grid-template-columns:minmax\(0,1fr\)\}/, '卡片 340 以下上下排，360 手機標題完整、設備列整寬')
  assert.match(rule(css, '.asn-acct .asn-acct-cloudpair'), /flex:none;margin-left:auto/, '配對鈕靠右端')
  assert.match(rule(css, '.asn-acct-cloudname'), /min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap/, '長名字省略不撐開')
  assert.match(rule(css, '.asn-acct-cloudstate'), /flex:none/, '狀態小標籤不被擠掉')
  assert.match(read('ui/themes/base/kit.css'), /\.asn-btn\.fixed\{width:92px\}/, '固定寬鈕同一寬度')
  const probe = read('test/smoke/probes/cloudClaim.mjs')
  assert.match(probe, /asn-acct-cloudtitle/, '冒煙探測量雲端列排法')
  assert.match(probe, /title\.scrollWidth > title\.clientWidth/, '冒煙探測量真版面：標題未被截掉')
})
