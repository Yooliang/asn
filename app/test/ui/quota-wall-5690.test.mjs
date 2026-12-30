import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { reactive, rig, settle } from '../helpers/narrow-sheet-rig.mjs'
import { rosterView } from '../../ui/lib/account/account-roster.mjs'
import { quotaRingView, quotaWallView, ringLevel } from '../../ui/lib/account/quota-ring.mjs'
import { QUOTA_WALL_TEXT, accountPartners, quotaWallCells } from '../../ui/lib/account/quota-wall.mjs'
import { LOCAL_KEYS } from '../../ui/lib/settings/local-prefs.mjs'

import { pullDown, waitSettle } from '../helpers/sheet-pull.mjs'
const { AsnQuotaWall } = await import('../../ui/parts/quota-wall.mjs')
const { AsnAccountViewToggle } = await import('../../ui/parts/account-view-toggle.mjs')
const { useQuotaWall } = await import('../../ui/pages/list/use-quota-wall.mjs')
const { accountViewState, pickAccountView, readAccountView } = await import('../../ui/lib/account/account-view.mjs')
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const NOW = Date.parse('2026-12-21T10:00:00Z')
const H = 3600_000
const iso = ms => new Date(ms).toISOString()
const win = (name, left, resetsInH = 5) => ({ name, left_pct: left, resets_at: iso(NOW + resetsInH * H), read_at: iso(NOW - 60_000), read_node: 'W' })
const node = (id, current) => ({ node: id, current, reported_at: iso(NOW) })
const entry = (vendor, account, windows, nodes = []) => ({ vendor, account, plan: 'max', windows, seen_at: iso(NOW - 60_000), seen_node: 'W', nodes })

const ROSTER = { now: iso(NOW), accounts: [
  entry('muse', 'muse.one', [win('weekly', 50)], [node('W', true)]),
  entry('claude', 'ne762fec', [win('five_hour', 18), win('weekly', 50)], [node('W', true), node('H', true)]),
  entry('claude', 'cwen0708', [win('five_hour', 41), win('weekly', 70)], [node('W', false)]),
  entry('claude', 'mu.yang', [win('five_hour', 60), win('weekly', 9)], [node('H', false)]),
  entry('codex', 'ops.relay', [win('weekly', 76)], [node('W', true)]),
  entry('gemini', 'cwen0708', [], []),
  entry('grok', 'g.one', [], [node('W', false)]),
] }
const VIEW = () => rosterView(ROSTER, { now: NOW, nodeLabel: n => ({ W: '工作機', H: '30家用' })[n] ?? '' })
const cellOf = (cells, vendor, account) => cells.find(c => c.vendor === vendor && c.account === account)
const friend = (id, nick, engine) => ({ id, nick, engine })
const dev = (key, label, buddies, over = {}) => ({ key, label, self: false, kind: '電腦', online: true, buddies, ...over })
const DEVICES = [
  dev('W', '工作機', [friend('p1', 'asn西川', 'claude'), friend('p2', 'asn雯', ''), friend('p3', '小碼', 'codex'), friend('p1', 'asn西川', 'claude'), friend('p9', '視窗名單', 'asn')], { self: true }),
  dev('H', '30家用', [friend('p4', 'asn悠', 'claude')]),
  dev('P', '手機', null, { kind: '手機' }),
]

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
const store = new Map()
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) } })
after(() => {
  probe.unmount()
  if (hadStorage) Object.defineProperty(globalThis, 'localStorage', hadStorage); else delete globalThis.localStorage
})

test('#5690 圓環值取各額度視窗剩最少的那個：兩個視窗取小的、只有一個就用那個', () => {
  const two = quotaWallView({ bars: [{ label: '5 小時', pct: 41 }, { label: '每週', pct: 9 }] })
  assert.equal(two.ring.pct, 9)
  assert.equal(two.ring.level, 'low')
  const flip = quotaWallView({ bars: [{ label: '5 小時', pct: 12 }, { label: '每週', pct: 80 }] })
  assert.equal(flip.ring.pct, 12)
  const one = quotaWallView({ bars: [{ label: '每週', pct: 76 }] })
  assert.equal(one.ring.pct, 76)
  assert.equal(one.ring.level, ringLevel(76))
})

test('#5690 過期的視窗與讀不到數字的視窗不算進最少；全部讀不到就是灰格，不帶任何原因文字', () => {
  const expired = quotaWallView({ bars: [{ label: '5 小時', pct: 3, expired: true }, { label: '每週', pct: 30 }] })
  assert.equal(expired.ring.pct, 30)
  const junk = quotaWallView({ bars: [{ label: '5 小時', pct: 'x' }, { label: '每週', pct: 55 }] })
  assert.equal(junk.ring.pct, 55)
  for (const quota of [{ bars: [{ label: '5 小時', pct: 3, expired: true }], text: '已重置，待更新' }, { bars: [], text: '沒有額度資料' }, {}]) {
    const view = quotaWallView(quota)
    const ring = quotaRingView(quota)
    assert.equal(view.kind, 'blank')
    assert.deepEqual(Object.keys(view).sort(), ['kind', 'stale'])
    assert.ok((ring.title || ring.sub).length > 0)
  }
  assert.equal(quotaWallView({ bars: [{ label: '每週', pct: 5 }] }, { loginLost: true }).kind, 'blank')
  assert.equal(quotaWallView({ bars: [{ label: '每週', pct: 5 }] }, { subLapsed: true }).kind, 'blank')
})

test('#5690 剩 0% 畫紅色空環；帳號卡的圓環取值方式不變', () => {
  const view = quotaWallView({ bars: [{ label: '5 小時', pct: 0 }, { label: '每週', pct: 40 }] })
  assert.equal(view.ring.pct, 0)
  assert.equal(view.ring.level, 'low')
  const card = quotaRingView({ bars: [{ label: '5 小時', pct: 0 }, { label: '每週', pct: 40 }] })
  assert.equal(card.ring.pct, 40)
})

test('#5690 順序固定：先照廠商順序、同廠商再照帳號名，不管額度高低與是否在用', () => {
  const cells = quotaWallCells(VIEW().vendors)
  assert.deepEqual(cells.map(c => `${c.vendor}:${c.account}`), ['claude:cwen0708', 'claude:mu.yang', 'claude:ne762fec', 'codex:ops.relay', 'gemini:cwen0708', 'grok:g.one', 'muse:muse.one'])
})

test('#5690 每格的資料：百分比、等級、灰格沒有文字、無障礙名稱', () => {
  const cells = quotaWallCells(VIEW().vendors)
  const cwen = cellOf(cells, 'claude', 'cwen0708')
  assert.deepEqual([cwen.kind, cwen.pct, cwen.level, cwen.aria], ['ring', 41, 'ok', 'Claude cwen0708 剩餘 41%'])
  assert.equal(cellOf(cells, 'claude', 'mu.yang').pct, 9)
  assert.equal(cellOf(cells, 'claude', 'ne762fec').level, 'mid')
  const gray = cellOf(cells, 'gemini', 'cwen0708')
  assert.deepEqual([gray.kind, gray.pct, gray.arc], ['blank', null, ''])
  assert.equal(gray.aria, 'Gemini cwen0708')
  assert.ok(!('text' in gray))
})

test('#5690 登入失效的帳號畫灰格', () => {
  const cells = quotaWallCells(VIEW().vendors, { loginLostOf: (vendor, a) => vendor === 'claude' && a.account === 'cwen0708' })
  assert.equal(cellOf(cells, 'claude', 'cwen0708').kind, 'blank')
  assert.equal(cellOf(cells, 'claude', 'mu.yang').kind, 'ring')
})

test('#5690 夥伴用哪個帳號：該設備上這個廠商在用的帳號；引擎空值當 claude；同一人只列一次', () => {
  const vendors = VIEW().vendors
  const names = (vendor, account) => accountPartners(vendors, { vendor, account }, DEVICES).map(p => `${p.name}@${p.device}`)
  assert.deepEqual(names('claude', 'ne762fec'), ['asn西川@工作機', 'asn雯@工作機', 'asn悠@30家用'])
  assert.deepEqual(names('codex', 'ops.relay'), ['小碼@工作機'])
  assert.deepEqual(names('claude', 'cwen0708'), [])
})

test('#6338 Muse 帳號沒有節點回報也列得出夥伴：只有一個 Muse 帳號時列引擎相符者，多個帳號不猜', () => {
  const devices = [
    dev('W', '工作機', [friend('m1', '布丁', 'muse'), friend('p1', 'asn西川', 'claude')], { self: true }),
    dev('C', '雲端', [friend('m2', '湯圓', 'muse'), friend('m1', '布丁', 'muse')]),
    dev('H', '30家用', [friend('m3', '離線的', 'muse')], { online: false }),
  ]
  const one = rosterView({ now: iso(NOW), accounts: [entry('muse', 'cwen1982@muse.ai', [win('weekly', 50)], [])] }, { now: NOW }).vendors
  assert.deepEqual(accountPartners(one, { vendor: 'muse', account: 'cwen1982@muse.ai' }, devices).map(p => `${p.name}@${p.device}`), ['布丁@工作機', '湯圓@雲端'])
  const claimed = rosterView({ now: iso(NOW), accounts: [entry('muse', 'cwen1982@muse.ai', [win('weekly', 50)], [node('W', true)])] }, { now: NOW }).vendors
  assert.deepEqual(accountPartners(claimed, { vendor: 'muse', account: 'cwen1982@muse.ai' }, devices).map(p => `${p.name}@${p.device}`), ['布丁@工作機'])
  const two = rosterView({ now: iso(NOW), accounts: [
    entry('muse', 'a@muse.ai', [win('weekly', 50)], []),
    entry('muse', 'b@muse.ai', [win('weekly', 60)], []),
  ] }, { now: NOW }).vendors
  assert.deepEqual(accountPartners(two, { vendor: 'muse', account: 'a@muse.ai' }, devices), [])
})

test('#6338 多個 Muse 帳號各自對到用它的夥伴：設備回報的帳號定歸屬，證據衝突不雙列、沒證據不猜', () => {
  const museOn = accounts => [{ key: 'muse', accounts }]
  const devices = [
    dev('W', '雲端甲', [friend('m1', '布丁', 'muse'), friend('p1', 'asn西川', 'claude')], { cloud: true, vendors: museOn([{ email: 'A@muse.ai', current: true }]) }),
    dev('C', '雲端乙', [friend('m2', '湯圓', 'muse')], { cloud: true, vendors: museOn([{ email: 'b@muse.ai' }]) }),
    dev('D', '雲端丙', [friend('m3', '芋圓', 'muse')], { cloud: true, vendors: museOn([{ email: 'a@muse.ai' }, { email: 'b@muse.ai', current: true }]) }),
    dev('E', '雲端丁', [friend('m4', '皮皮', 'muse')], { cloud: true, vendors: museOn([{ email: 'a@muse.ai', current: true }, { email: 'b@muse.ai', current: true }]) }),
    dev('F', '雲端戊', [friend('m5', '麻糬', 'muse')], { cloud: true, vendors: museOn([{ email: 'b@muse.ai', current: true }]) }),
    dev('G', '雲端己', [friend('m6', '米血', 'muse')], { cloud: true }),
    dev('K', '雲端庚', [friend('m7', '黑輪', 'muse')], { cloud: true }),
  ]
  const vendors = rosterView({ now: iso(NOW), accounts: [
    entry('muse', 'a@muse.ai', [win('weekly', 50)], [node('F', true), node('K', true)]),
    entry('muse', 'b@muse.ai', [win('weekly', 60)], []),
  ] }, { now: NOW }).vendors
  const names = account => accountPartners(vendors, { vendor: 'muse', account }, devices).map(p => `${p.name}@${p.device}`)
  assert.deepEqual(names('a@muse.ai'), ['布丁@雲端甲', '黑輪@雲端庚'])
  assert.deepEqual(names('b@muse.ai'), ['湯圓@雲端乙', '芋圓@雲端丙', '麻糬@雲端戊'])
})

test('#6338 抽屜每筆單行「名字（機器）」：機器名小字跟在名字後面，窄版不換成兩列', () => {
  const css = read('ui/parts/quota-wall.css')
  const row = css.match(/\.asn-qd-partner\{([^}]*)\}/)?.[1] ?? ''
  assert.match(row, /flex-direction:row/)
  assert.match(row, /flex-wrap:nowrap/)
  assert.match(css, /\.asn-qd-device\{[^}]*font-size:var\(--fs-2\)/)
  assert.equal(QUOTA_WALL_TEXT.on('工作機'), '（工作機）')
})

test('#5690 同一台設備同一廠商有兩個在用帳號時，那台的夥伴不列', () => {
  const roster = { now: iso(NOW), accounts: [
    entry('claude', 'a.one', [win('weekly', 50)], [node('W', true)]),
    entry('claude', 'a.two', [win('weekly', 60)], [node('W', true), node('H', true)]),
  ] }
  const vendors = rosterView(roster, { now: NOW }).vendors
  assert.deepEqual(accountPartners(vendors, { vendor: 'claude', account: 'a.one' }, DEVICES), [])
  assert.deepEqual(accountPartners(vendors, { vendor: 'claude', account: 'a.two' }, DEVICES).map(p => p.name), ['asn悠'])
})

test('#5690 離線設備、手機設備、其他引擎的夥伴不列；同帳號多台在用各台的夥伴都列', () => {
  const vendors = VIEW().vendors
  const offline = DEVICES.map(d => (d.key === 'H' ? { ...d, online: false } : d))
  assert.deepEqual(accountPartners(vendors, { vendor: 'claude', account: 'ne762fec' }, offline).map(p => p.name), ['asn西川', 'asn雯'])
  const withPhone = DEVICES.map(d => (d.key === 'H' ? { ...d, buddies: null, kind: '手機' } : d))
  assert.deepEqual(accountPartners(vendors, { vendor: 'claude', account: 'ne762fec' }, withPhone).map(p => p.name), ['asn西川', 'asn雯'])
  const both = accountPartners(vendors, { vendor: 'claude', account: 'ne762fec' }, DEVICES)
  assert.deepEqual(new Set(both.map(p => p.device)), new Set(['工作機', '30家用']))
  assert.ok(!both.some(p => p.id === 'p9'))
})

test('#5690 rosterView 每個帳號帶出正在用它的設備代號', () => {
  const ne = VIEW().vendors.find(v => v.key === 'claude').accounts.find(a => a.account === 'ne762fec')
  assert.deepEqual([...ne.currentNodes].sort(), ['H', 'W'])
  const cw = VIEW().vendors.find(v => v.key === 'claude').accounts.find(a => a.account === 'cwen0708')
  assert.deepEqual(cw.currentNodes, [])
})

test('#5690 檢視選擇：預設列表、記住額度牆、讀到怪值回列表、鍵已登記', () => {
  assert.ok(LOCAL_KEYS.includes('asnAccountView'))
  store.clear()
  assert.equal(readAccountView(), 'list')
  pickAccountView('wall')
  assert.equal(store.get('asnAccountView'), 'wall')
  assert.equal(readAccountView(), 'wall')
  assert.equal(accountViewState().value, 'wall')
  store.set('asnAccountView', 'x{')
  assert.equal(readAccountView(), 'list')
  pickAccountView('list')
  assert.equal(store.get('asnAccountView'), 'list')
  assert.equal(accountViewState().value, 'list')
})

const mountWall = (props, drawer = null) => mountComponent(AsnQuotaWall, { cells: quotaWallCells(VIEW().vendors), partnersOf: cell => accountPartners(VIEW().vendors, cell, DEVICES), layout: 'split', drawer, ...props })
const cellBtn = (m, key) => m.find(`[data-cell="${key}"]`)

test('#5690 額度牆每格只有圖示、帳號名、圓環與中央百分比；灰格是虛線空環、沒有原因行；沒有等級字、小字、使用中', async () => {
  const m = mountWall({})
  try {
    const buttons = m.findAll('.asn-qcell')
    assert.equal(buttons.length, 7)
    const cwen = cellBtn(m, 'claude|cwen0708')
    assert.equal(cwen.getAttribute('aria-label'), 'Claude cwen0708 剩餘 41%')
    assert.equal(cwen.querySelector('.asn-qcell-name').textContent, 'cwen0708')
    assert.equal(cwen.querySelector('.asn-ring-num').textContent.replace(/\s/g, ''), '41%')
    assert.ok(cwen.querySelector('.asn-qcell-vi svg'))
    assert.ok(cwen.querySelector('.asn-ring.lv-ok'))
    assert.ok(!cwen.textContent.replace(/\s/g, '').replace('cwen0708', '').replace('41%', ''), '除了帳號名與百分比沒有別的字')
    assert.ok(cellBtn(m, 'claude|mu.yang').querySelector('.asn-ring.lv-low'))
    assert.ok(cellBtn(m, 'claude|ne762fec').querySelector('.asn-ring.lv-mid'))
    const gray = cellBtn(m, 'gemini|cwen0708')
    assert.ok(gray.classList.contains('is-blank'))
    assert.ok(gray.querySelector('.asn-ring.is-blank'))
    assert.equal(gray.querySelector('.asn-ring-num').textContent, '—')
    assertNoEl(gray, '.asn-qcell-why')
    assert.equal(gray.getAttribute('title'), null)
    assert.equal(gray.getAttribute('aria-label'), 'Gemini cwen0708')
    assert.equal(gray.textContent.replace(/\s/g, ''), 'cwen0708—')
    const text = m.container.textContent
    for (const bad of ['使用中', '5 小時', '每週', 'Max', '快用完 ']) assert.ok(!text.includes(bad), `不該出現「${bad}」`)
    assert.deepEqual([...m.findAll('.asn-qwall-legend li')].map(li => li.textContent.replace(/\s/g, '')), ['充足30%以上', '偏低10～30%', '快用完不到10%'])
  } finally { m.unmount() }
})

test('#6182 格線順著排：格寬 150–180px、寬版至多八欄、窄版至少三欄，窄版寬版同一條規則', () => {
  const css = read('ui/parts/quota-wall.css')
  assert.ok(!css.includes('--qwall-cols'), '欄數不再寫死')
  assert.ok(!/@media|@container/.test(css), '不寫第二套斷點')
  const grid = css.match(/\.asn-qwall-grid\{([^}]*)\}/)?.[1] ?? ''
  assert.match(grid, /grid-template-columns:repeat\(auto-fill,minmax\(min\(150px,calc\(\(100% - 2\*var\(--sp-2\) - 1px\)\/3\)\),1fr\)\)/)
  assert.match(grid, /gap:var\(--sp-2\)/)
  assert.match(grid, /max-width:calc\(9\*150px \+ 8\*var\(--sp-2\) - 1px\)/)
  assert.match(css, /\.asn-qwall-grid li\{[^}]*max-width:180px/)
  const gap = Number(read('ui/themes/base/kit.css').match(/--sp-2:(\d+)px/)[1])
  const layoutOf = w => {
    const gridW = Math.min(w, 9 * 150 + 8 * gap - 1)
    const minTrack = Math.min(150, (gridW - 2 * gap - 1) / 3)
    const cols = Math.max(1, Math.floor((gridW + gap) / (minTrack + gap)))
    const card = Math.min((gridW - gap * (cols - 1)) / cols, 180)
    return { cols, card: Math.round(card * 10) / 10 }
  }
  assert.deepEqual(layoutOf(320), { cols: 3, card: 101.3 })
  assert.deepEqual(layoutOf(360), { cols: 3, card: 114.7 })
  assert.deepEqual(layoutOf(600), { cols: 3, card: 180 })
  assert.deepEqual(layoutOf(800), { cols: 5, card: 153.6 })
  assert.deepEqual(layoutOf(1000), { cols: 6, card: 160 })
  assert.deepEqual(layoutOf(1200), { cols: 7, card: 164.6 })
  assert.deepEqual(layoutOf(1280), { cols: 8, card: 153 })
  assert.deepEqual(layoutOf(2400), { cols: 8, card: 169.6 })
  for (let w = 300; w <= 2400; w += 7) {
    const { cols, card } = layoutOf(w)
    assert.ok(cols >= 3 && cols <= 8, `寬 ${w} 欄數 ${cols}`)
    assert.ok(card <= 180, `寬 ${w} 格寬 ${card}`)
    if (w >= 466) assert.ok(card >= 150, `寬 ${w} 格寬 ${card}`)
  }
  for (const [layout, cls] of [['stack', 'is-stack'], ['split', 'is-split']]) {
    const m = mountWall({ layout })
    try { assert.ok(m.find('.asn-qwall').classList.contains(cls)) } finally { m.unmount() }
  }
})

test('#5690 按格升起抽屜：標題、帳號名與剩餘百分比、夥伴名與所在設備；重複按不開第二個', async () => {
  const m = mountWall({})
  try {
    await m.trigger(cellBtn(m, 'claude|ne762fec'), 'click'); await settle(m)
    await m.trigger(cellBtn(m, 'claude|ne762fec'), 'click'); await settle(m)
    assert.equal(m.findAll('.m-ops', m.document.body).length, 1)
    assert.equal(m.find('.m-ops-h', m.document.body).textContent, QUOTA_WALL_TEXT.drawerTitle)
    assert.equal(m.find('.asn-qd-who .asn-qd-account', m.document.body).textContent, 'ne762fec')
    assert.equal(m.find('.asn-qd-remain', m.document.body).textContent, '剩餘 18%')
    const rows = [...m.findAll('.asn-qd-partner', m.document.body)].map(b => `${b.querySelector('.asn-qd-name').textContent}|${b.querySelector('.asn-qd-device').textContent}`)
    assert.deepEqual(rows, ['asn西川|（工作機）', 'asn雯|（工作機）', 'asn悠|（30家用）'])
  } finally { m.unmount() }
})

test('#5690 沒有夥伴時抽屜寫「目前沒有夥伴在用這個帳號」，灰格的抽屜不寫剩餘百分比', async () => {
  const m = mountWall({})
  try {
    await m.trigger(cellBtn(m, 'gemini|cwen0708'), 'click'); await settle(m)
    assert.equal(m.find('.asn-qd-empty', m.document.body).textContent, '目前沒有夥伴在用這個帳號')
    assertNoEl(m.document.body, '.asn-qd-partner')
    assertNoEl(m.document.body, '.asn-qd-remain')
  } finally { m.unmount() }
})

test('#5690 按夥伴名字前往該夥伴的對話並關抽屜；關閉鈕與點外面也能關，不前往', async () => {
  const m = mountWall({})
  try {
    await m.trigger(cellBtn(m, 'claude|ne762fec'), 'click'); await settle(m)
    await m.trigger(m.find('[data-partner="p4"]', m.document.body), 'click'); await settle(m)
    assert.deepEqual(m.emitted('partner'), [['p4']])
    assertNoEl(m.document.body, '.m-ops')
    await m.trigger(cellBtn(m, 'claude|ne762fec'), 'click'); await settle(m)
    assert.equal(m.find('.m-ops-cancel', m.document.body).textContent, '關閉')
    await m.trigger(m.find('.m-ops-cancel', m.document.body), 'click'); await settle(m)
    assertNoEl(m.document.body, '.m-ops')
    await m.trigger(cellBtn(m, 'claude|ne762fec'), 'click'); await settle(m)
    await m.trigger(m.find('.m-ops', m.document.body), 'click'); await settle(m)
    assertNoEl(m.document.body, '.m-ops')
    assert.equal(m.emitted('partner').length, 1)
  } finally { m.unmount() }
})

test('#5690 關閉抽屜後焦點回到被按的格子', async () => {
  const m = mountWall({})
  try {
    const btn = cellBtn(m, 'claude|ne762fec')
    btn.focus()
    await m.trigger(btn, 'click'); await settle(m)
    await m.trigger(m.find('.m-ops-cancel', m.document.body), 'click'); await settle(m)
    assert.ok(document.activeElement === cellBtn(m, 'claude|ne762fec'))
  } finally { m.unmount() }
})

test('#5690 抽屜所屬帳號消失時關閉；版面旋轉（窄轉寬）時關閉；整面額度牆被拆掉時關閉並清狀態', async () => {
  const P = reactive({ cells: quotaWallCells(VIEW().vendors), layout: 'stack' })
  const t = rig()
  t.back.enter()
  const quota = useQuotaWall(t.sheetNav)
  const m = mountComponent({ render: () => globalThis.Vue.h(AsnQuotaWall, { ...P, drawer: quota, partnersOf: cell => accountPartners(VIEW().vendors, cell, DEVICES) }) })
  try {
    await m.trigger(cellBtn(m, 'claude|ne762fec'), 'click'); await settle(m)
    assert.equal(quota.st.key, 'claude|ne762fec')
    assert.equal(t.nav.sheet, 'quota-wall')
    P.cells = P.cells.filter(c => c.key !== 'claude|ne762fec'); await settle(m); t.flush(); await settle(m)
    assert.equal(quota.st.key, '')
    assert.equal(t.nav.sheet, '')
    assertNoEl(m.document.body, '.m-ops')
    P.cells = quotaWallCells(VIEW().vendors)
    await settle(m)
    await m.trigger(cellBtn(m, 'claude|mu.yang'), 'click'); await settle(m)
    assert.equal(quota.st.key, 'claude|mu.yang')
    P.layout = 'split'; await settle(m); t.flush(); await settle(m)
    assert.equal(quota.st.key, '')
    assert.equal(t.nav.sheet, '')
    await m.trigger(cellBtn(m, 'claude|mu.yang'), 'click'); await settle(m)
    assert.equal(t.nav.sheet, 'quota-wall')
    m.unmount(); for (let i = 0; i < 3; i++) { t.flush(); await new Promise(r => setTimeout(r, 0)) }
    assert.equal(quota.st.key, '')
    assert.equal(t.nav.sheet, '')
  } finally { t.end() }
})

test('#5690 窄版：系統返回鍵收抽屜；選了夥伴要等返回記錄退完才前往，期間再按格子不開第二個抽屜', async () => {
  const t = rig()
  t.back.enter()
  const quota = useQuotaWall(t.sheetNav)
  const m = mountWall({ layout: 'stack' }, quota)
  try {
    await m.trigger(cellBtn(m, 'claude|ne762fec'), 'click'); await settle(m)
    assert.equal(t.nav.sheet, 'quota-wall')
    await m.trigger(cellBtn(m, 'claude|ne762fec'), 'click'); await settle(m)
    t.press(); t.flush(); await settle(m)
    assertNoEl(m.document.body, '.m-ops')
    assert.equal(t.nav.sheet, '')
    await m.trigger(cellBtn(m, 'claude|ne762fec'), 'click'); await settle(m)
    await m.trigger(m.find('[data-partner="p1"]', m.document.body), 'click')
    quota.open('claude|mu.yang')
    assert.equal(quota.st.key, '', '記錄還沒退完，不准再開')
    assert.equal(m.emitted('partner').length, 0)
    for (let i = 0; i < 20 && t.nav.sheet !== ''; i++) { t.flush(); if (t.nav.sheet === '') break; await new Promise(r => setTimeout(r, 0)) }
    await settle(m)
    assert.deepEqual(m.emitted('partner'), [['p1']])
    quota.open('claude|mu.yang'); await settle(m)
    assert.equal(quota.st.key, 'claude|mu.yang')
  } finally { m.unmount(); for (let i = 0; i < 3; i++) { t.flush(); await new Promise(r => setTimeout(r, 0)) } t.end() }
})

test('#5690 兩顆圖示鈕：整組有名稱、各自有可讀名稱與選取狀態，按了送出檢視', async () => {
  const m = mountComponent(AsnAccountViewToggle, { value: 'wall' })
  try {
    assert.equal(m.find('[role="group"]').getAttribute('aria-label'), '帳號檢視')
    const [list, wall] = [...m.findAll('button')]
    assert.deepEqual([list.getAttribute('aria-label'), wall.getAttribute('aria-label')], ['列表', '額度牆'])
    assert.deepEqual([list.getAttribute('aria-pressed'), wall.getAttribute('aria-pressed')], ['false', 'true'])
    assert.ok(list.querySelector('svg') && wall.querySelector('svg'))
    await m.trigger(list, 'click')
    assert.deepEqual(m.emitted('pick'), [['list']])
  } finally { m.unmount() }
})

const panelSt = (over = {}) => ({ devices: DEVICES, myAccounts: VIEW(), accounts: { list: [], current: null, msg: '', autoNote: '', busy: false, confirmDel: '', allowSwitch: false }, ...over })
const mountPanel = (props, catKey = 'accounts') => mountComponent(SettingsPanel, { title: '設定：帳號', st: panelSt(), meAv: '', catKey, caps: { hostAgents: false }, ...props })

test('#5690 寬版帳號頁：標題右側有兩顆鈕，預設列表、切到額度牆後顯示格子、再切回列表；設備頁沒有這兩顆', async () => {
  store.clear(); pickAccountView('list')
  const m = mountPanel({})
  try {
    assert.ok(m.find('.panel-hbar .panel-h'))
    assert.ok(m.find('.panel-hbar [role="group"][aria-label="帳號檢視"]'))
    assert.ok(m.find('.dv-my'))
    assertNoEl(m, '.asn-qwall')
    await m.trigger(m.find('.panel-hbar [data-value="wall"]'), 'click'); await settle(m)
    assert.equal(m.findAll('.asn-qcell').length, 7)
    assert.ok(m.find('.asn-qwall.is-split'))
    assertNoEl(m, '.dv-my')
    assert.equal(store.get('asnAccountView'), 'wall')
    await m.trigger(m.find('.panel-hbar [data-value="list"]'), 'click'); await settle(m)
    assert.ok(m.find('.dv-my'))
    assertNoEl(m, '.asn-qwall')
  } finally { m.unmount() }
  const dm = mountPanel({ title: '設定：設備' }, 'devices')
  try { assertNoEl(dm, '.asn-icon-seg') } finally { dm.unmount() }
})

test('#5690 帳號頁額度牆：名單還沒讀到時不畫額度牆，顯示與列表相同的空狀態；窄版是三欄；按夥伴送出前往事件', async () => {
  pickAccountView('wall')
  const empty = mountPanel({ st: panelSt({ myAccounts: null }) })
  try {
    assertNoEl(empty, '.asn-qwall')
    assert.ok(empty.find('small.dv-none'))
  } finally { empty.unmount() }
  const m = mountPanel({ title: '', layout: 'stack' })
  try {
    assert.ok(m.find('.asn-qwall.is-stack'))
    assertNoEl(m, '.asn-icon-seg')
    await m.trigger(cellBtn(m, 'claude|ne762fec'), 'click'); await settle(m)
    await m.trigger(m.find('[data-partner="p4"]', m.document.body), 'click'); await settle(m)
    assert.deepEqual(m.emitted('buddy'), [['p4']])
  } finally { m.unmount(); pickAccountView('list') }
})

test('#5690 窄版標題列：設備／帳號切換搬進標題列，額度牆與列表兩顆鈕只在帳號分頁出現', () => {
  const html = read('ui/pages/list/list.html')
  assert.match(html, /<asn-phone-head v-else-if="narrowSet\.seg" chat back :title="fourthTitle" @back="fourthBack"><template #right><asn-account-view-toggle v-if="caps\.accountRoster !== false && narrowSet\.acctTab === 'accounts'" :value="acctView\.value" @pick="pickAcctView"><\/asn-account-view-toggle><asn-acct-tabs :tab="narrowSet\.acctTab" @pick="narrowSet\.setAcctTab"><\/asn-acct-tabs><\/template><\/asn-phone-head>/)
  const body = html.slice(html.indexOf('<div class="nf-body'), html.indexOf('</section>', html.indexOf('<div class="nf-body')))
  assert.ok(!body.includes('<asn-acct-tabs'), '切換不再放在內容區')
  assert.match(body, /<settings-panel v-if="narrowSet\.panel"[^>]*:quota-wall="quotaWall"/)
  assert.match(read('ui/pages/list/use-quota-wall.mjs'), /bindSheetBack\(\{ record: 'quota-wall'/)
  assert.match(read('ui/parts/quota-wall-drawer.mjs'), /<asn-dialog [^>]*layout="stack"/)
})

test('#5690 樣式：復古外觀預設藏起 .lic，兩顆圖示鈕要自己放行；抽屜掛到 body，沒有軌道補丁；寬欄標題列把鈕推到右側；格子等高', () => {
  const css = read('ui/parts/quota-wall.css')
  assert.match(css, /\.asn-icon-seg \.asn-iseg \.lic\{display:inline-block/)
  assert.ok(!/\.nsw-pager[^{]*:has\([^)]*\.asn-qdrawer\)/.test(css), '不再有頁面軌道的定位補丁')
  assert.ok(css.includes('.asn-qwall'), '前提：額度牆樣式還在，上面的否定才有意義')
  assert.match(css, /\.panel-hbar\{[^}]*justify-content:flex-end/)
  assert.match(css, /\.asn-qwall-grid li\{[^}]*display:flex/)
})

test('#5702 下拉關閉：額度牆抽屜收掉、返回記錄只退一次（不雙退）、不前往任何夥伴', async () => {
  const t = rig()
  t.back.enter()
  const quota = useQuotaWall(t.sheetNav)
  const m = mountWall({ layout: 'stack' }, quota)
  try {
    const before = t.depth()
    await m.trigger(cellBtn(m, 'claude|ne762fec'), 'click'); await settle(m)
    assert.equal(t.nav.sheet, 'quota-wall')
    assert.equal(t.depth(), before + 1, '前提：開抽屜推了一筆記錄')
    await pullDown(m, { by: 260 }); await waitSettle()
    for (let i = 0; i < 3; i++) { t.flush(); await settle(m) }
    assertNoEl(m.document.body, '.m-ops', '下拉後抽屜收掉')
    assert.equal(quota.st.key, '')
    assert.equal(t.nav.sheet, '')
    assert.equal(t.depth(), before, '記錄剛好退一筆，沒有多退')
    assert.equal(t.pending(), 0)
    assert.deepEqual(m.emitted('partner'), [])
  } finally { m.unmount(); t.end() }
})
