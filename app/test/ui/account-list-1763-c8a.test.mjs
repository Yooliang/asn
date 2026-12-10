// 「帳號清單」共用元件 AsnAccountList（#1763 C8a，U11）：電腦設定頁的帳號頁與手機的帳號頁用同一份，按廠牌分區畫帳號；畫面只搬不改。
// 這支守元件本身：兩種版面（split＝電腦、stack＝手機）的根元素、class、標籤、屬性、順序，空清單句、登入失效條、額度指引、card 插槽與預設插槽的位置、版面填錯值當 split。
// 資料一律用真函式算出來的形狀：rosterView（廠牌區段）、vendorSections／quotaGuideFor（額度指引）、loginLostNotices（登入失效條），不自己捏假物件。
// 兩個殼的接線（真的掛載 SettingsPanel、用 m.html 裡真的那一段標籤）與「舊 class 放不回殼裡」的鎖在 account-list-wiring-1763-c8a.test.mjs。
// 版面排出來的樣子（位置、大小、計算樣式）happy-dom 不排版，改由 PR 的真瀏覽器逐元素比對守。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnAccountList, ACCOUNT_LIST_LAYOUTS } from '../../ui/parts/account-list.mjs'
import { LOGIN_LOST_TEXT, ROSTER_TEXT, loginLostNotices, rosterView } from '../../ui/lib/account/account-roster.mjs'
import { quotaGuideFor, vendorSections } from '../../ui/lib/account/quota-readers.mjs'
import { vendorIconSvg } from '../../ui/lib/roster/vendor-icons.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const NOW = Date.parse('2026-12-06T12:00:00Z')
const H = 3600_000
const iso = ms => new Date(ms).toISOString()
const NODE = 'aaaaaaaa-0000-4000-8000-000000000001'
const nodeLabel = () => '家用機'
const entry = (vendor, account, plan = 'max') => ({
  vendor, account, plan, windows: [{ name: 'weekly', left_pct: 72, resets_at: null, read_at: iso(NOW - 3 * H), read_node: NODE }],
  seen_at: iso(NOW - H), seen_node: NODE, nodes: [{ node: NODE, current: true, reported_at: iso(NOW - H) }],
})
// 兩個廠牌：Claude 兩個帳號、Codex 一個帳號（rosterView 真的算出來的 { title, empty, vendors }）
const MY = rosterView({ now: iso(NOW), accounts: [entry('claude', 'one@x.test'), entry('claude', 'two@x.test', 'pro'), entry('codex', 'c@x.test', 'plus')] }, { nodeLabel, now: NOW })
const EMPTY_MY = rosterView({ now: iso(NOW), accounts: [] }, { nodeLabel, now: NOW })
// 額度指引：Grok 沒開額度上報時，vendorSections 會補一個空的 Grok 區段
const READERS_OFF = { grok: false, agy: false, minimax: [], minimaxSupported: false, status: { grok: '', agy: '' }, extra: false, extraRefresh: false, extraDirs: [] }
const SECTIONS = vendorSections(MY, READERS_OFF)
const guideOf = key => quotaGuideFor(key, READERS_OFF)
// 登入失效條：用真的 loginLostNotices，餵一台登入失效的設備列
const NOTICES = loginLostNotices(MY.vendors, (vendor, a) => (vendor === 'claude' && a.account === 'one@x.test' ? [{ node: NODE, label: '家用機', self: true, loginFailed: true }] : []))

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 3; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
// 帳號卡插槽：記錄每次被呼叫的 { vendor, acct }，畫一個看得到的小標記（真的元件畫的是帳號卡，這裡只量元件傳出什麼）
const makeSlots = () => {
  const calls = []
  return {
    calls,
    slots: {
      card: ({ vendor, acct }) => { calls.push({ vendor: vendor.key, account: acct.account, section: vendor }); return globalThis.Vue.h('li', { class: 'probe-card', 'data-acct': `${vendor.key}|${acct.account}` }, acct.account) },
      default: () => globalThis.Vue.h('ul', { class: 'probe-tail' }, [globalThis.Vue.h('li', 'tail')]),
    },
  }
}
const mountList = async (props, slots) => {
  const m = mountComponent(AsnAccountList, props, { slots })
  await settle(m)
  return m
}
const childTags = el => [...el.children].map(c => `${c.tagName.toLowerCase()}${c.className ? '.' + c.className : ''}`)

test('版面種類只有 split、stack 兩種', () => {
  assert.deepEqual([...ACCOUNT_LIST_LAYOUTS], ['split', 'stack'])
  assert.ok(Object.isFrozen(ACCOUNT_LIST_LAYOUTS))
})

test('電腦（split）：根元素是 <section class="dv-my">，只有 class 與 aria-label，沒有 role；沒有手機版面的 class', async () => {
  const { slots } = makeSlots()
  const m = await mountList({ layout: 'split', vendors: SECTIONS, title: MY.title }, slots)
  try {
    assert.equal(m.container.children.length, 1, '單一根，不多包一層')
    const root = m.container.firstElementChild
    assert.equal(root.tagName, 'SECTION')
    assert.deepEqual([...root.attributes].map(a => a.name), ['class', 'aria-label'])
    assert.equal(root.getAttribute('class'), 'dv-my')
    assert.equal(root.getAttribute('aria-label'), '我的帳號')
    assert.equal(root.getAttribute('role'), null)
    assert.ok(!/(^|[^\w-])m-dv-/.test(m.container.innerHTML), '電腦版面沒有 m-dv-* class')
  } finally { m.unmount() }
})

test('手機（stack）：根元素是 <section class="m-dv-my" role="region">，aria-label 是標題；沒有電腦版面的 class', async () => {
  const { slots } = makeSlots()
  const m = await mountList({ layout: 'stack', vendors: MY.vendors, title: MY.title }, slots)
  try {
    assert.equal(m.container.children.length, 1)
    const root = m.container.firstElementChild
    assert.equal(root.tagName, 'SECTION')
    assert.deepEqual([...root.attributes].map(a => a.name), ['class', 'role', 'aria-label'], '屬性順序與搬家前相同')
    assert.equal(root.getAttribute('class'), 'm-dv-my')
    assert.equal(root.getAttribute('role'), 'region')
    assert.equal(root.getAttribute('aria-label'), '我的帳號')
    assert.ok(!/(^|[^\w-])dv-/.test(m.container.innerHTML), '手機版面沒有 dv-* class')
  } finally { m.unmount() }
})

test('填別的版面值（未知、空字串、沒給）一律當 split', async () => {
  for (const layout of ['wide', '', undefined]) {
    const { slots } = makeSlots()
    const m = await mountList({ ...(layout === undefined ? {} : { layout }), vendors: MY.vendors, title: MY.title }, slots)
    try {
      assert.equal(m.container.firstElementChild.getAttribute('class'), 'dv-my', `layout=${JSON.stringify(layout)}`)
      assert.equal(m.findAll('.m-dv-my').length, 0)
    } finally { m.unmount() }
  }
})

test('廠牌區段（電腦）：每個廠牌一個 div.dv-my-v[data-vendor]，標頭 header.dv-vh＝圖示＋廠牌名，底下 ul.dv-accts；順序照傳進來的', async () => {
  const { slots } = makeSlots()
  const m = await mountList({ layout: 'split', vendors: MY.vendors, title: MY.title }, slots)
  try {
    const secs = m.findAll('.dv-my-v')
    assert.deepEqual(secs.map(s => s.getAttribute('data-vendor')), ['claude', 'codex'])
    for (const [i, v] of MY.vendors.entries()) {
      assert.deepEqual(childTags(secs[i]), ['header.dv-vh', 'ul.dv-accts'], '沒有額度指引時只有標頭與帳號清單')
      const head = secs[i].querySelector('header')
      assert.deepEqual(childTags(head), ['span.dv-vicon', 'b'])
      assert.equal(head.querySelector('span').getAttribute('aria-hidden'), 'true')
      assert.equal(head.querySelector('b').textContent, v.label)
    }
  } finally { m.unmount() }
})

test('廠牌區段（手機）：div.m-dv-my-v[data-vendor] → header.m-dv-vh（span.m-dv-vi＋b）→ ul.m-dv-accts', async () => {
  const { slots } = makeSlots()
  const m = await mountList({ layout: 'stack', vendors: MY.vendors, title: MY.title }, slots)
  try {
    const secs = m.findAll('.m-dv-my-v')
    assert.deepEqual(secs.map(s => s.getAttribute('data-vendor')), ['claude', 'codex'])
    for (const [i, v] of MY.vendors.entries()) {
      assert.deepEqual(childTags(secs[i]), ['header.m-dv-vh', 'ul.m-dv-accts'])
      const head = secs[i].querySelector('header')
      assert.deepEqual(childTags(head), ['span.m-dv-vi', 'b'])
      assert.equal(head.querySelector('span').getAttribute('aria-hidden'), 'true')
      assert.equal(head.querySelector('b').textContent, v.label)
    }
  } finally { m.unmount() }
})

test('廠牌圖示：標頭放 vendorIconSvg 畫出來的圖（電腦與手機同一支），不同廠牌圖不同', async () => {
  for (const [layout, cls] of [['split', 'dv-vicon'], ['stack', 'm-dv-vi']]) {
    const { slots } = makeSlots()
    const m = await mountList({ layout, vendors: MY.vendors, title: MY.title }, slots)
    try {
      const icons = m.findAll(`.${cls}`).map(e => e.innerHTML)
      assert.equal(icons.length, 2)
      assert.ok(icons.every(h => h.includes('<svg')), `${layout}：標頭裡是 svg`)
      assert.ok(icons[0].includes('#D97757'), `${layout}：Claude 的圖（取自 vendorIconSvg('claude')）`)
      assert.ok(vendorIconSvg('claude').includes('#D97757') && !icons[1].includes('#D97757'), `${layout}：Codex 是另一張圖`)
    } finally { m.unmount() }
  }
})

test('空清單句：有 empty 才畫（電腦 <small>、手機 <p class="m-fine">），是整塊的第一個子元素；沒有就不畫', async () => {
  assert.equal(EMPTY_MY.empty, ROSTER_TEXT.empty, '前提：rosterView 沒有帳號時真的給這句')
  for (const [layout, tag, cls] of [['split', 'small', ''], ['stack', 'p', 'm-fine']]) {
    const { slots } = makeSlots()
    const withEmpty = await mountList({ layout, vendors: EMPTY_MY.vendors, title: EMPTY_MY.title, empty: EMPTY_MY.empty }, slots)
    try {
      const first = withEmpty.container.firstElementChild.firstElementChild
      assert.equal(first.tagName.toLowerCase(), tag, `${layout}：標籤`)
      assert.equal(first.className, cls, `${layout}：class`)
      assert.equal(first.textContent, ROSTER_TEXT.empty)
      assert.equal(withEmpty.findAll('[data-vendor]').length, 0, '沒有廠牌區段')
    } finally { withEmpty.unmount() }
    const without = await mountList({ layout, vendors: MY.vendors, title: MY.title, empty: '' }, slots)
    try {
      assert.ok(!without.container.textContent.includes(ROSTER_TEXT.empty), `${layout}：沒有 empty 就不畫`)
      assert.equal(without.container.firstElementChild.firstElementChild.className, layout === 'split' ? 'dv-my-v' : 'm-dv-my-v', `${layout}：第一個子元素是廠牌區段`)
    } finally { without.unmount() }
  }
})

test('登入失效條：有項目才畫（電腦 ul.dv-lostnotes、手機 ul.m-dv-lostnotes，role=status，一項一個 li）；空陣列不畫；位置在空清單句之後、廠牌區段之前', async () => {
  assert.equal(NOTICES.length, 1, '前提：loginLostNotices 真的算出一則')
  assert.ok(NOTICES[0].text.includes(LOGIN_LOST_TEXT.who('家用機', true)), '前提：文字是真函式寫的')
  for (const [layout, cls, sec] of [['split', 'dv-lostnotes', 'dv-my-v'], ['stack', 'm-dv-lostnotes', 'm-dv-my-v']]) {
    const { slots } = makeSlots()
    const m = await mountList({ layout, vendors: MY.vendors, title: MY.title, notices: NOTICES }, slots)
    try {
      const ul = m.find(`ul.${cls}`)
      assert.ok(ul, `${layout}：有登入失效條`)
      assert.equal(ul.getAttribute('role'), 'status')
      assert.deepEqual([...ul.querySelectorAll('li')].map(li => li.textContent), NOTICES.map(n => n.text))
      assert.equal(ul.nextElementSibling.className, sec, `${layout}：後面接廠牌區段`)
    } finally { m.unmount() }
    const none = await mountList({ layout, vendors: MY.vendors, title: MY.title, notices: [] }, slots)
    try { assertNoEl(none, `.${cls}`, `${layout}：空陣列不畫`) } finally { none.unmount() }
  }
})

test('額度指引（只有電腦傳 guideOf）：有字的廠牌多一塊 div.dv-vq＞small.dv-guide，放在標頭與帳號清單之間；沒傳 guideOf 就不畫', async () => {
  assert.deepEqual(SECTIONS.map(s => s.key), ['claude', 'codex', 'grok'], '前提：Grok 沒開額度上報，vendorSections 補了一個空區段')
  const { slots } = makeSlots()
  const m = await mountList({ layout: 'split', vendors: SECTIONS, title: MY.title, guideOf }, slots)
  try {
    const secs = m.findAll('.dv-my-v')
    assert.deepEqual(secs.map(s => childTags(s)), [['header.dv-vh', 'ul.dv-accts'], ['header.dv-vh', 'ul.dv-accts'], ['header.dv-vh', 'div.dv-vq', 'ul.dv-accts']])
    const guide = secs[2].querySelector('.dv-vq > small.dv-guide')
    assert.equal(guide.textContent, quotaGuideFor('grok', READERS_OFF))
    assert.equal(secs[2].querySelectorAll('.dv-accts > *').length, 0, '指引那個區段沒有帳號卡')
    assert.equal(m.findAll('.dv-vq').length, 1, '其他廠牌沒有指引就不畫')
  } finally { m.unmount() }
  const bare = await mountList({ layout: 'split', vendors: SECTIONS, title: MY.title }, slots)
  try { assert.equal(bare.findAll('.dv-vq').length, 0, '沒傳 guideOf：不畫指引'); assert.equal(bare.findAll('.dv-my-v').length, 3, '區段本身還是畫') } finally { bare.unmount() }
})

test('額度指引跟著有沒有傳 guideOf：電腦窄版（stack）有傳就畫；手機的殼不傳，畫面不變', async () => {
  const { slots } = makeSlots()
  const narrow = await mountList({ layout: 'stack', vendors: SECTIONS, title: MY.title, guideOf }, slots)
  try {
    assert.equal(narrow.findAll('.m-dv-my-v > .dv-vq > small.dv-guide').length, 1)
    assert.ok(narrow.container.textContent.includes(quotaGuideFor('grok', READERS_OFF)))
  } finally { narrow.unmount() }
  const phone = await mountList({ layout: 'stack', vendors: SECTIONS, title: MY.title }, slots)
  try {
    assert.equal(phone.findAll('.dv-vq, .dv-guide').length, 0)
    assert.equal(phone.findAll('.m-dv-my-v').length, 3)
  } finally { phone.unmount() }
})

test('card 插槽：每個帳號呼叫一次，帶 { vendor: 廠牌區段, acct: 帳號 }，畫在那個廠牌的 ul 裡、順序照傳進來的（電腦與手機各一遍）', async () => {
  for (const [layout, ul, sec] of [['split', 'ul.dv-accts', '.dv-my-v'], ['stack', 'ul.m-dv-accts', '.m-dv-my-v']]) {
    const { slots, calls } = makeSlots()
    const m = await mountList({ layout, vendors: MY.vendors, title: MY.title }, slots)
    try {
      assert.deepEqual(calls.map(c => `${c.vendor}|${c.account}`), ['claude|one@x.test', 'claude|two@x.test', 'codex|c@x.test'], `${layout}：呼叫順序與次數`)
      assert.ok(calls.every((c, i) => c.section === MY.vendors[i < 2 ? 0 : 1]), `${layout}：vendor 就是那個廠牌區段（含 key、label、accounts）`)
      const lists = m.findAll(ul)
      assert.deepEqual(lists.map(u => [...u.children].map(li => li.getAttribute('data-acct'))), [['claude|one@x.test', 'claude|two@x.test'], ['codex|c@x.test']], `${layout}：卡片在各自廠牌的清單裡`)
      assert.deepEqual(m.findAll(sec).map(s => s.querySelectorAll('.probe-card').length), [2, 1])
    } finally { m.unmount() }
  }
})

test('card 插槽：沒有帳號的廠牌區段（例如只有額度指引的 Grok）不呼叫插槽、清單是空的', async () => {
  const { slots, calls } = makeSlots()
  const m = await mountList({ layout: 'split', vendors: SECTIONS, title: MY.title, guideOf }, slots)
  try {
    assert.equal(calls.length, 3, '三個帳號，Grok 區段沒有')
    assert.equal(m.findAll('.dv-my-v')[2].querySelector('.dv-accts').children.length, 0)
  } finally { m.unmount() }
})

test('預設插槽：放在所有廠牌區段之後、還在整塊裡面（最後一個子元素）；沒有廠牌區段時也在空清單句與登入失效條之後', async () => {
  for (const [layout, sec] of [['split', 'dv-my-v'], ['stack', 'm-dv-my-v']]) {
    const { slots } = makeSlots()
    const m = await mountList({ layout, vendors: MY.vendors, title: MY.title, notices: NOTICES }, slots)
    try {
      const root = m.container.firstElementChild
      const kids = [...root.children]
      assert.equal(kids.at(-1).className, 'probe-tail', `${layout}：預設插槽是整塊的最後一個子元素`)
      assert.ok(kids.at(-1).parentElement === root, `${layout}：還在 section 裡面`)
      const lastSec = kids.map(k => k.className).lastIndexOf(sec)
      assert.ok(lastSec >= 0 && lastSec < kids.length - 1, `${layout}：在最後一個廠牌區段之後`)
      assert.equal(m.findAll('.probe-tail').length, 1)
    } finally { m.unmount() }
    const noVendors = await mountList({ layout, vendors: [], title: EMPTY_MY.title, empty: EMPTY_MY.empty, notices: NOTICES }, slots)
    try {
      const kids = [...noVendors.container.firstElementChild.children]
      assert.deepEqual(kids.map(k => k.tagName.toLowerCase()), [layout === 'split' ? 'small' : 'p', 'ul', 'ul'], `${layout}：空清單句、登入失效條、預設插槽`)
      assert.equal(kids.at(-1).className, 'probe-tail')
    } finally { noVendors.unmount() }
  }
})

test('沒給預設插槽也沒給 card 插槽：只畫標頭與空的帳號清單，不報錯', async () => {
  const m = await mountList({ layout: 'split', vendors: MY.vendors, title: MY.title })
  try {
    assert.equal(m.findAll('.dv-my-v').length, 2)
    assert.equal(m.findAll('.dv-accts > *').length, 0)
  } finally { m.unmount() }
})

test('元件只畫與發事件：不碰 Tauri、不引入平台能力表、不存任何東西，只引入廠牌圖示與版面旗標', () => {
  const src = read('../../ui/parts/account-list.mjs')
  const imports = [...src.matchAll(/^import .* from '([^']+)'/gm)].map(m => m[1])
  assert.deepEqual(imports, ['../lib/roster/vendor-icons.mjs', './layout.mjs'])
  const code = src.replace(/^\s*\/\/.*$/gm, '')
  assert.doesNotMatch(code, /invoke|caps|localStorage|store\(|emit/i)
})
