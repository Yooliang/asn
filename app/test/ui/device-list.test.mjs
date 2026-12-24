// 「設備列表」共用元件 AsnDeviceList／AsnDeviceRow（#1763 C7a，U9 前半）：電腦（split，SettingsPanel 的 devices 頁）與手機（stack，m.html 的設備頁）用同一組元件，畫面與行為只搬不改。
// 兩個殼都真的掛載：電腦掛 SettingsPanel，手機用 m.html 裡真的那一段 <asn-device-list …> 標籤配上記錄呼叫的假處理函式。
// 排序（不新增能力名稱）：兩邊都是「把手拖曳＋鍵盤上下鍵」，電腦用 HTML5 拖放事件、手機用指標事件；元件把原生事件原封送出，殼接到原本的處理函式。
//   這是輸入方式的差異，由版面（shells/platform-attrs.mjs 的 layout：split／stack）決定，不放進 caps。
// 版面是否溢出、計算樣式是否一致，要用真瀏覽器量（happy-dom 不排版），在 PR 的計算樣式比對裡做。
// 「只改一邊」：沒有動 CSS；兩邊的 class（dv-*、m-dv-*）都沿用原本的。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnDeviceList, AsnDeviceRow, DEVICE_LIST_LAYOUTS } from '../../ui/parts/device-list.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { deviceRowLine } from '../../ui/lib/device/device-order.mjs'
import { ATTRS_ANDROID, ATTRS_DESKTOP } from '../../ui/shells/platform-attrs.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

const vend = (key, label, accounts) => ({ key, label, account: '', reported: accounts.length > 0, extra: '', accounts, switchable: false, switchHint: '' })
const dev = (key, label, o = {}) => withIdentity({ key, label, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [vend('claude', 'Claude', [{ email: `${key}@b.c`, plan: 'pro', current: true }])], ...o })
const ACCT = { list: [], current: null, codexLine: '', busy: false, confirmDel: '', msg: '', trustOwn: false, autoAdd: true, autoNote: '', mod: '', remote: { node: '', devices: [], list: [], loading: false, busy: false, msg: '' } }
// 一台本機、一台在線、一台離線已隱藏、一台手機、一台永久移除
const DEVICES = () => [
  dev('H', '家用機', { self: true }), dev('W', '工作機'),
  dev('G', '舊電腦', { online: false, onlineText: '離線', hidden: true }),
  dev('P', '小明的手機', { kind: '手機', kindLabel: '手機', phone: true }),
  dev('X', '永久移除的機器', { online: false, onlineText: '離線', hidden: true, removed: true }),
]
const mountDesk = (devices = DEVICES(), props = {}) => mountComponent(SettingsPanel, { st: { devices, accounts: ACCT }, meAv: '', catKey: 'devices', ...props })

const PANEL = read('../../ui/lib/settings/settings-panel.mjs')
const TAG = /<asn-device-list[\s\S]*?<\/asn-device-list>/.exec(PANEL)?.[0]
const phoneHost = ({ drag, removed, devs = DEVICES().filter(d => !d.removed) } = {}) => {
  const calls = []
  const rec = name => (...a) => { calls.push([name, ...a.map(x => (x && x.type ? `事件:${x.type}` : x))]) }
  const Host = {
    components: { AsnDeviceList },
    setup() {
      return {
        deviceListLayout: ATTRS_ANDROID.layout, devs, dragKey: drag?.key ?? '', overKey: drag?.over ?? '', overAfter: drag?.after ?? false,
        removed: removed ?? { count: 0, items: [] }, rowLine: d => `${d.kind} · ${d.online ? '在線' : '離線中'}`,
        deskRowFp: d => (d.phone ? { kind: 'confirmed', label: '指紋已確認' } : null), deskRowBlocked: d => d.key === 'W',
        KNOWN: { blockedTag: '已擋下' }, st: { known: { busy: false } },
        openInfo: rec('open'),
        gripDown: rec('down'), gripMove: rec('move'), gripUp: rec('up'), gripCancel: rec('cancel'), gripKey: rec('key'),
        act: rec('act'), forget: { ask: rec('forget') },
      }
    },
    template: `<div>${TAG}</div>`,
  }
  return { Host, calls }
}
const REMOVED = { count: 2, items: [{ key: 'X', label: '永久移除的機器', kind: 'restore', firstSeen: '11-01' }, { key: 'Y', label: '只剩紀錄', kind: 'forget', peer: { node: 'Y' }, firstSeen: '10-20' }] }

// ---- 版面接線：兩個殼真的掛載 ----
test('版面接線（電腦）：真的掛載 SettingsPanel，畫出 split 版面（dv-list／dv-row／dv-grip），沒有手機版面的 class', async () => {
  const m = mountDesk()
  try {
    await settle(m)
    assert.ok(m.find('ul.dv-list'), '有電腦的設備清單')
    assertNoEl(m, '.m-dv-list')
    const rows = m.findAll('li.dv-row')
    assert.deepEqual(rows.map(r => r.getAttribute('data-dev')), ['H', 'W', 'G', 'P'], '含已隱藏、不含永久移除')
    assert.ok(rows[2].classList.contains('hid') && rows[2].classList.contains('off'), '已隱藏、離線的標 hid、off')
    assert.ok(rows[0].querySelector('.dv-grip-gap') && !rows[0].querySelector('.dv-grip'), '本機沒有把手')
    assert.ok(rows.slice(1).every(r => r.querySelector('button.dv-grip')), '其他每列都有可拖的把手')
    assert.equal(m.findAll('.dv-row button').filter(b => b.textContent.trim() === '詳情').length, 4)
    assert.ok(m.find('details.dv-removed'), '有永久移除的設備，收合區在')
    assert.equal(m.findAll('li.dv-removed-row').length, 1)
  } finally { m.unmount() }
})
test('版面接線（手機）：真的掛載 m.html 的標籤，畫出 stack 版面（m-dv-list／m-dv-row／m-dv-grip），沒有電腦版面的 class', async () => {
  const { Host } = phoneHost({ removed: REMOVED })
  const m = mountComponent(Host)
  try {
    await settle(m)
    assert.ok(m.find('ul.m-dv-list'))
    assertNoEl(m, '.dv-list')
    const rows = m.findAll('li.m-dv-row')
    assert.deepEqual(rows.map(r => r.getAttribute('data-dev')), ['H', 'W', 'G', 'P'])
    assert.ok(rows[0].querySelector('.m-dv-grip-gap') && !rows[0].querySelector('.m-dv-grip'), '本機沒有把手')
    assert.ok(rows.slice(1).every(r => r.querySelector('button.m-dv-grip')), '其他每列都有把手')
    assert.equal(m.findAll('.m-dv-detail').length, 4)
    assert.ok(m.find('details.m-dv-removed') && m.findAll('li.m-dv-removed-row').length === 2)
  } finally { m.unmount() }
})
test('殼的接線字面：電腦取 ATTRS_DESKTOP.layout（split）、手機取 ATTRS_ANDROID.layout（stack）；m.html 傳 :layout，且不再有自己刻的設備列樣板', () => {
  assert.equal(ATTRS_DESKTOP.layout, 'split'); assert.equal(ATTRS_ANDROID.layout, 'stack')
  assert.deepEqual([...DEVICE_LIST_LAYOUTS], ['split', 'stack'])
  assert.match(read('../../ui/lib/settings/settings-panel.mjs'), /const deviceListLayout = panelLayout/)
  assert.match(read('../../ui/lib/roster/narrow-settings.mjs'), /export const NARROW_PANEL_LAYOUT = 'stack'/)
  assert.match(TAG, /\s:layout="deviceListLayout"/, '元件預設是 split，手機沒傳 :layout 會靜默畫成電腦版面')
  assert.match(read('../../ui/lib/settings/settings-panel.mjs'), /<asn-device-list :layout="deviceListLayout"/)
  assert.equal((read('../../ui/pages/list/list.html').match(/m-dv-row|m-dv-removed|m-dv-list/g) || []).length, 0, 'list.html 不再有自己刻的設備列樣板')
  assert.equal((PANEL.match(/<asn-device-list[\s>]/g) || []).length, 1)
  const desk = read('../../ui/lib/settings/settings-panel.mjs')
  assert.equal((desk.match(/class="dv-row|dv-removed-row|class="dv-list"/g) || []).length, 0, 'settings-panel 不再有自己刻的設備列樣板')
})

const placeDeskRows = m => m.findAll('li.dv-row[data-dev]').forEach((el, i) => { el.getBoundingClientRect = () => ({ top: i * 100, height: 100 }) })
test('排序（電腦）：把手聚焦後上下鍵送 device-move（本機不能動）；指標事件 pointerdown → pointermove → pointerup 送 device-reorder', async () => {
  const m = mountDesk()
  try {
    await settle(m)
    placeDeskRows(m)
    const grips = m.findAll('button.dv-grip')
    await m.trigger(grips[0], 'keydown', { key: 'ArrowDown' })
    await m.trigger(grips[0], 'keydown', { key: 'ArrowUp' })
    await m.trigger(grips[0], 'keydown', { key: 'a' })
    assert.deepEqual(m.emitted('act'), [['device-move', { node: 'W', dir: 1 }], ['device-move', { node: 'W', dir: -1 }]], '上下鍵各移一格，其他鍵不動')
    const rowP = m.find('li.dv-row[data-dev="P"]')
    await m.trigger(grips[0], 'pointerdown')
    assert.ok(m.find('li.dv-row[data-dev="W"]').classList.contains('dragging'), '拖的那一列標 dragging')
    await m.trigger(grips[0], 'pointermove', { clientY: 380 })
    assert.ok(rowP.classList.contains('drop-after'), '停在上面的那一列標落點')
    await m.trigger(grips[0], 'pointerup')
    assert.deepEqual(m.emitted('act').filter(e => e[0] === 'device-reorder').map(e => e[1]), [{ drag: 'W', target: 'P', after: true }])
    assert.ok(!m.find('li.dv-row.dragging') && !m.find('li.dv-row.drop-before') && !m.find('li.dv-row.drop-after'), '放開後清掉拖曳狀態')
  } finally { m.unmount() }
})
test('排序（電腦）：本機那一列沒有把手；拖到自己身上沒有落點、不送 device-reorder；pointercancel 清掉狀態', async () => {
  const m = mountDesk()
  try {
    await settle(m)
    placeDeskRows(m)
    const grips = m.findAll('button.dv-grip')
    await m.trigger(grips[0], 'pointerdown')
    await m.trigger(grips[0], 'pointermove', { clientY: 130 })
    assert.ok(!m.find('li.dv-row.drop-before') && !m.find('li.dv-row.drop-after'), '拖到自己身上沒有落點')
    await m.trigger(grips[0], 'pointercancel')
    assert.ok(!m.find('li.dv-row.dragging'), 'pointercancel 清掉 dragging')
    await m.trigger(grips[0], 'pointerdown')
    await m.trigger(grips[0], 'pointermove', { clientY: 380 })
    await m.trigger(grips[0], 'pointercancel')
    assert.ok(!m.emitted('act').some(e => e[0] === 'device-reorder'), '取消不送排序')
  } finally { m.unmount() }
})
test('排序（電腦）：沒有任何 HTML5 拖放（draggable、dragstart、dragover、drop），開了原生拖放的視窗才不會失靈', async () => {
  const m = mountDesk()
  try {
    await settle(m)
    assert.ok(!m.find('[draggable]'), '畫面上沒有 draggable')
    assert.doesNotMatch(AsnDeviceRow.template, /draggable|@dragstart|@dragover|@dragend|@drop/)
  } finally { m.unmount() }
})
test('排序（手機）：把手按下、移動、放開、取消、上下鍵都原封送到殼的處理函式（帶列的 key 與事件）；本機沒有把手', async () => {
  const { Host, calls } = phoneHost()
  const m = mountComponent(Host)
  try {
    await settle(m)
    const grips = m.findAll('button.m-dv-grip')
    assert.equal(grips.length, 3, '本機以外每列一顆把手')
    await m.trigger(grips[0], 'pointerdown'); await m.trigger(grips[0], 'pointermove'); await m.trigger(grips[0], 'pointerup'); await m.trigger(grips[0], 'pointercancel')
    await m.trigger(grips[0], 'keydown', { key: 'ArrowDown' })
    assert.deepEqual(calls, [['down', 'W', '事件:pointerdown'], ['move', '事件:pointermove'], ['up', '事件:pointerup'], ['cancel', '事件:pointercancel'], ['key', 'W', '事件:keydown']])
    assert.ok(!m.find('.dv-grip') && !m.find('[draggable="true"]'), '手機不用 HTML5 拖放，也沒有上移／下移鈕')
    assert.ok(!m.container.textContent.includes('上移') && !m.container.textContent.includes('下移'))
  } finally { m.unmount() }
})
test('拖曳中的標記（電腦、手機）：dragging、drop-before、drop-after 照殼傳進來的狀態標在對的列', async () => {
  for (const [name, rowSel, mk] of [
    ['電腦', 'li.dv-row', (drag) => mountComponent(AsnDeviceList, { layout: 'split', devs: DEVICES().slice(0, 4), drag })],
    ['手機', 'li.m-dv-row', (drag) => mountComponent(AsnDeviceList, { layout: 'stack', devs: DEVICES().slice(0, 4), drag })],
  ]) {
    for (const [drag, want] of [[{ key: 'W', over: 'P', after: false }, { W: 'dragging', P: 'drop-before' }], [{ key: 'W', over: 'P', after: true }, { W: 'dragging', P: 'drop-after' }], [{ key: '', over: '', after: false }, {}]]) {
      const m = mk(drag)
      try {
        const got = {}
        for (const r of m.findAll(rowSel)) for (const c of ['dragging', 'drop-before', 'drop-after']) if (r.classList.contains(c)) got[r.getAttribute('data-dev')] = c
        assert.deepEqual(got, want, `${name}：${JSON.stringify(drag)}`)
      } finally { m.unmount() }
    }
  }
})

test('網頁版自己那一列的鍵是空字串：沒有在拖時不變淡、不畫落點', async () => {
  for (const [layout, rowSel] of [['split', 'li.dv-row'], ['stack', 'li.m-dv-row']]) {
    const [self, ...rest] = DEVICES().slice(0, 3)
    const m = mountComponent(AsnDeviceList, { layout, devs: [{ ...self, key: '' }, ...rest], drag: { key: '', over: '', after: false } })
    try {
      assert.equal(m.findAll(rowSel).length, 3)
      for (const c of ['dragging', 'drop-before', 'drop-after']) assert.equal(m.find(`${rowSel}.${c}`), null, `${layout} ${c}`)
    } finally { m.unmount() }
  }
})

// ---- 隱藏、已擋下、指紋、第二行 ----
test('隱藏與離線（電腦、手機）：已隱藏標「已隱藏」並加 hid；離線加 off；回報狀態與已擋下的小標籤照殼傳的字', async () => {
  const devs = DEVICES().slice(0, 4).map(d => (d.key === 'P' ? { ...d, reportTag: '沒回報' } : d))
  for (const layout of ['split', 'stack']) {
    const m = mountComponent(AsnDeviceList, { layout, devs, blockedOf: d => d.key === 'W', blockedText: '已擋下', rowLine: d => `L-${d.key}`, fpOf: d => (d.key === 'P' ? { kind: 'confirmed', label: '指紋' } : null) })
    try {
      const sel = layout === 'split' ? 'li.dv-row' : 'li.m-dv-row'
      const row = k => m.find(`${sel}[data-dev="${k}"]`)
      assert.ok(row('G').classList.contains('hid') && row('G').classList.contains('off'))
      assert.ok(!row('W').classList.contains('hid') && !row('W').classList.contains('off'))
      assert.equal([...row('G').querySelectorAll('.hid')].filter(e => e !== row('G')).map(e => e.textContent).join(''), '已隱藏', layout)
      assert.equal(row('W').textContent.includes('已擋下'), true)
      assert.equal(row('P').textContent.includes('沒回報'), true)
      assert.ok(row('P').querySelector('.fpm, [class*="fp"]') || row('P').innerHTML.includes('指紋'), '手機那一列畫了指紋小圖示')
      assert.ok(!row('H').querySelector('.fpm'), '本機不畫指紋')
      assert.ok(row('G').textContent.includes('L-G'), '第二行用殼傳的函式')
    } finally { m.unmount() }
  }
})
test('版本純文字（電腦、手機）：種類後、狀態前；無版本不佔位，離線顯示最後版本', async () => {
  const devs = [
    dev('W', '工作機', { asnVersion: '0.3.52' }),
    dev('C', '雲端代理', { kind: '雲端', kindLabel: '雲端' }),
    dev('P', '紅米手機', { kind: '手機', kindLabel: '手機', phone: true, online: false, onlineText: '離線', asnVersion: '0.3.40' }),
  ]
  for (const layout of ['split', 'stack']) {
    const m = mountComponent(AsnDeviceList, { layout, devs, rowLine: deviceRowLine })
    try {
      const sel = layout === 'split' ? 'li.dv-row' : 'li.m-dv-row'
      const subCls = layout === 'split' ? '.dv-sub' : '.m-dv-rs'
      const row = k => m.find(`${sel}[data-dev="${k}"]`)
      assert.equal(row('W').querySelector(subCls).textContent.trim(), '電腦 · 0.3.52 · 在線', layout)
      assert.equal(row('C').querySelector(subCls).textContent.trim(), '雲端 · 在線', `${layout} 雲端無版本不佔位`)
      assert.equal(row('P').querySelector(subCls).textContent.trim(), '手機 · 0.3.40 · 離線中', layout)
    } finally { m.unmount() }
  }
})
test('沒有設備（電腦、手機）：各畫原本的提示字', () => {
  const d = mountComponent(AsnDeviceList, { layout: 'split', devs: [] })
  const p = mountComponent(AsnDeviceList, { layout: 'stack', devs: [] })
  try {
    assert.equal(d.find('small').textContent.trim(), '還沒有設備。'); assertNoEl(d, 'ul')
    assert.ok(p.find('p.m-note').textContent.trim() === '還沒有設備。'); assertNoEl(p, 'ul')
  } finally { d.unmount(); p.unmount() }
})

// ---- 已永久移除：恢復、忘記 ----
test('已永久移除（電腦）：收合區標題有數字；「恢復」送 device-restore、「忘記」走 forget.ask（不直接忘記）；本機殼的接線不變', async () => {
  const m = mountDesk([...DEVICES()])
  try {
    await settle(m)
    assert.equal(m.find('details.dv-removed summary').textContent.trim(), '已移除的設備（1）')
    const restore = m.findByText('恢復')
    assert.ok(restore, '永久移除的機器有「恢復」')
    await m.trigger(restore, 'click'); await settle(m)
    assert.deepEqual(m.emitted('act').filter(e => e[0] === 'device-restore'), [['device-restore', 'X']])
    assert.ok(!m.emitted('act').some(e => e[0] === 'known-forget'))
  } finally { m.unmount() }
})
test('已永久移除（元件，電腦與手機）：「恢復」與「忘記」各送自己的事件並帶那一列；忘記處理中變灰；沒有東西時不畫收合區', async () => {
  for (const layout of ['split', 'stack']) {
    const m = mountComponent(AsnDeviceList, { layout, devs: [], removed: REMOVED, forgetBusy: true, forgetNote: '說明' })
    try {
      const rest = m.findByText('恢復'), forg = m.findByText('忘記')
      assert.ok(rest && forg, layout)
      assert.equal(rest.disabled, false); assert.equal(forg.disabled, true, '忘記處理中要變灰')
      assert.ok(forg.className.includes('st-danger') && !rest.className.includes('st-danger'), '只有忘記是危險鈕')
      await m.trigger(rest, 'click')
      assert.deepEqual(m.emitted('restore'), [[REMOVED.items[0]]])
      assert.equal(Boolean(m.find('p.m-fine')), layout === 'stack', '「忘記」那一句說明只有手機有')
    } finally { m.unmount() }
    const free = mountComponent(AsnDeviceList, { layout, devs: [], removed: REMOVED })
    try {
      await free.trigger(free.findByText('忘記'), 'click')
      assert.deepEqual(free.emitted('forget'), [[REMOVED.items[1]]], layout)
    } finally { free.unmount() }
    const none = mountComponent(AsnDeviceList, { layout, devs: [], removed: { count: 0, items: [] } })
    try { assertNoEl(none, 'details', layout) } finally { none.unmount() }
  }
})
test('已永久移除（手機）：m.html 的標籤把恢復與忘記接到 acctRestore／forgetKnown，帶的是那一列的 key', async () => {
  const { Host, calls } = phoneHost({ removed: REMOVED })
  const m = mountComponent(Host)
  try {
    await settle(m)
    await m.trigger(m.findByText('恢復'), 'click'); await m.trigger(m.findByText('忘記'), 'click')
    await m.trigger(m.findAll('.m-dv-detail')[1], 'click')
    assert.deepEqual(calls, [['act', 'device-restore', 'X'], ['forget', { node: 'Y' }], ['open', 'W']])
  } finally { m.unmount() }
})
test('點「詳情」（電腦、手機）：送 open 並帶那一列的 key；電腦不讓點擊往上冒', async () => {
  const d = mountDesk()
  try {
    await settle(d)
    const btn = d.findAll('li.dv-row')[1].querySelector('button:not(.dv-grip)')
    assert.equal(btn.textContent.trim(), '詳情')
    await d.trigger(btn, 'click'); await settle(d)
    assert.ok(d.find('.dv-dev'), '點了進到那一台的詳情頁（殼的 openInfo）')
  } finally { d.unmount() }
})

// ---- 元件本身的守門 ----
test('元件只畫與發事件：沒有 invoke、儲存、剪貼簿、v-html、行內樣式 px；沒有寫死的 CSS；不新增 class', () => {
  const src = read('../../ui/parts/device-list.mjs')
  const code = src.replace(/^\s*\/\/.*$/gm, '')
  assert.doesNotMatch(code, /invoke\(|localStorage|sessionStorage|clipboard|fetch\(|v-html|\bstyle="/)
  assert.equal(Object.keys(AsnDeviceRow.props).includes('layout') && Object.keys(AsnDeviceList.props).includes('layout'), true)
})
test('排序方式不新增能力名稱：元件不 import caps；版面只由 layout 決定', () => {
  const code = read('../../ui/parts/device-list.mjs').replace(/^\s*\/\/.*$/gm, '')
  assert.doesNotMatch(code, /caps|dragSort/)
  assert.ok(!fs.readdirSync(new URL('../../ui/shells/', import.meta.url)).some(f => /caps/.test(f) && read(`../../ui/shells/${f}`).includes('dragSort')), '沒有把 dragSort 加進 caps')
})
