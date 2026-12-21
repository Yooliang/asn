import { test } from 'node:test'
import assert from 'node:assert/strict'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import fs from 'node:fs'
import { cases, row } from '../partner-menu-cases.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { scopeToBody } from '../helpers/sheet-pull.mjs'
import { MOBILE_FIXED_LOOK } from '../../ui/lib/settings/look-info.mjs'
import { NARROW_CHAT_PANE_PROPS, narrowChatPaneProps, narrowHasOps, narrowHeadView, narrowOpsView } from '../../ui/lib/roster/narrow-chat-view.mjs'
import { AsnPhoneChatHead, AsnPhoneOpsSheet } from '../../ui/parts/phone-frame.mjs'
import { NOT_PAIRED_YET_DESKTOP_TEXT, NOT_PAIRED_YET_TEXT } from '../../ui/lib/partner/partner-ops.mjs'

const MATRIX = JSON.parse(fs.readFileSync(new URL('../fixtures/partner-menu-matrix.json', import.meta.url), 'utf8'))
const CASES = cases()
const BY_CASE = new Map(CASES.map(c => [c.name, c]))
const pick = caseKey => { const c = BY_CASE.get(caseKey); assert.ok(c, `對照表少了 ${caseKey}`); return c }
const friendOf = (name, extra = {}) => ({ ...pick(name).friend, device: '工作機', ...extra })

test('手機參數單一來源：固定的那幾個參數與手機 m.html 一致，頭像／泡泡／工具列取手機的固定長相；Enter 換行跟著觸控鍵盤、自動聚焦跟著是不是手機', () => {
  assert.ok(Object.isFrozen(NARROW_CHAT_PANE_PROPS))
  assert.deepEqual({ ...NARROW_CHAT_PANE_PROPS }, {
    noBar: true, camera: true, phone: true, winMode: 'merged', hideBusyWarn: true,
    dpMode: 'inline', bubble: 'auto', toolbar: 'bottom',
  })
  assert.equal(NARROW_CHAT_PANE_PROPS.dpMode, MOBILE_FIXED_LOOK.dpMode)
  assert.equal(NARROW_CHAT_PANE_PROPS.bubble, MOBILE_FIXED_LOOK.bubble)
  assert.equal(NARROW_CHAT_PANE_PROPS.toolbar, MOBILE_FIXED_LOOK.toolbar)
  const onPhone = narrowChatPaneProps({ isPhone: true, touchKeyboard: capsAndroid.touchKeyboard })
  assert.ok(Object.isFrozen(onPhone))
  assert.deepEqual({ ...onPhone }, { ...NARROW_CHAT_PANE_PROPS, enterSends: false, active: false })
  assert.deepEqual({ ...narrowChatPaneProps({ isPhone: false, touchKeyboard: capsDesktop.touchKeyboard }) }, { ...NARROW_CHAT_PANE_PROPS }, '電腦不帶這兩項：沿用電腦自己的 Enter 送出與聚焦')
})

test('⋯ 選單：234 個真實情境，項目、順序、變灰原因逐格等於手機的輸出（管理項目＋邀請／群組項目）', () => {
  const diffs = []
  for (const c of CASES) {
    const v = narrowOpsView({ friend: c.friend, ctx: c.ctx, isPhone: true })
    const got = [...v.rows, ...v.groups].map(row)
    const want = MATRIX[c.name].phone
    if (JSON.stringify(got) !== JSON.stringify(want)) diffs.push(`${c.name}\n  手機：${JSON.stringify(want)}\n  窄版：${JSON.stringify(got)}`)
  }
  assert.deepEqual(diffs.slice(0, 3), [], `共 ${diffs.length} 格不同`)
})

test('⋯ 選單：電腦窄版和手機只差一句字（剛開不久那句換成電腦版的）與啟動中列的「移除這一列」（#4014，暫時列是這台電腦本機的，手機沒有），其餘項目、順序、能不能按逐格相同', () => {
  let swapped = 0
  for (const c of CASES) {
    const v = narrowOpsView({ friend: c.friend, ctx: c.ctx })
    const want = MATRIX[c.name].phone.map(s => s.replaceAll(NOT_PAIRED_YET_TEXT, NOT_PAIRED_YET_DESKTOP_TEXT))
    if (c.friend.pending === true) want.splice(want.length - 1, 0, 'dismiss-pending|移除這一列|ok||')
    if (JSON.stringify(want) !== JSON.stringify(MATRIX[c.name].phone)) swapped++
    assert.deepEqual([...v.rows, ...v.groups].map(row), want, c.name)
    assert.doesNotMatch([...v.notes, ...v.rows.map(r => r.reason)].join('\n'), /從手機操作/, c.name)
  }
  assert.ok(swapped > 0, '對照表裡要有剛開不久的夥伴，這支測試才有東西可比')
})

test('⋯ 選單：同一個原因出現兩次以上只在最上面寫一次（notes），那幾列自己不再重複；原因只有一次的留在那一列', () => {
  const withNotes = CASES.map(c => ({ c, v: narrowOpsView({ friend: c.friend, ctx: c.ctx }) })).filter(x => x.v.notes.length)
  assert.ok(withNotes.length > 0, '對照表裡要有出現共用原因的情境')
  for (const { v } of withNotes) for (const n of v.notes) {
    assert.ok(v.rows.some(r => r.ok === false && r.reason === n), '共用原因來自變灰的列')
    assert.ok(v.rows.filter(r => r.reason === n).every(r => r.why === ''), '共用原因不在每一列重寫')
  }
  const single = CASES.map(c => narrowOpsView({ friend: c.friend, ctx: c.ctx })).find(v => v.rows.some(r => r.why))
  assert.ok(single, '也要有只出現一次、留在列上的原因')
})

test('⋯ 選單：沒有夥伴就是空的；有沒有東西可開看管理項目或群組項目任一', () => {
  assert.deepEqual(narrowOpsView({}), { title: '', usage: null, notes: [], rows: [], groups: [] })
  assert.equal(narrowHasOps(narrowOpsView({})), false)
  assert.equal(narrowHasOps(null), false)
  const c = pick('claude|idle|P|ok')
  assert.equal(narrowHasOps(narrowOpsView({ friend: c.friend, ctx: c.ctx })), true)
  assert.equal(narrowHasOps(narrowOpsView({ friend: pick('room|idle|P|ok').friend, ctx: {} })), true, '群組只有群組那三項也算有')
  assert.equal(narrowOpsView({ friend: c.friend, ctx: c.ctx, usage: { label: '用量' } }).usage.label, '用量')
})

test('標題列檢視模型：底色（忙碌黃、離線灰、群組沒有離線底色）、名牌字、狀態行三種來源、⋯ 與名牌可不可按', () => {
  assert.equal(narrowHeadView({}), null)
  const idle = narrowHeadView({ friend: friendOf('claude|idle|P|ok', { psm: '寫測試' }), hasOps: true })
  assert.deepEqual(idle.rootClass, { 'is-busy': false, 'is-offline': false, 'm-plate-head': true })
  assert.equal(idle.plate.name, 'claude')
  assert.equal(idle.plate.machine, '工作機')
  assert.equal(idle.plate.disabled, false)
  assert.ok(idle.plate.aria.endsWith('，更多操作'), '有選單時名牌念出「更多操作」')
  assert.equal(idle.status.kind, 'friend')
  assert.equal(idle.status.psm, '寫測試')
  assert.equal(idle.more, true)
  const none = narrowHeadView({ friend: friendOf('claude|idle|P|ok'), hasOps: false })
  assert.equal(none.more, false)
  assert.equal(none.plate.disabled, true, '沒有選單，名牌不能按')
  assert.ok(!none.plate.aria.includes('更多操作'))
  assert.equal(narrowHeadView({ friend: friendOf('claude|busy|P|ok') }).rootClass['is-busy'], true)
  const off = narrowHeadView({ friend: friendOf('claude|offline|P|ok') })
  assert.equal(off.rootClass['is-offline'], true)
  assert.equal(off.plate.offline, true)
  const room = narrowHeadView({ friend: friendOf('room|idle|P|ok', { psm: '3 人在線', status: 'offline' }) })
  assert.equal(room.rootClass['is-offline'], false, '群組不套離線底色')
  assert.deepEqual(room.status, { kind: 'room', text: '3 人在線', psm: '' })
  const asking = narrowHeadView({ friend: friendOf('claude|idle|P|ok'), askLine: '等你選一個答案' })
  assert.deepEqual(asking.status, { kind: 'ask', text: '等你選一個答案', psm: '' })
  assert.equal(asking.plate.state, '等你選一個答案', '問答框那行字也換進名牌的狀態段')
  assert.equal(asking.plate.sub, '工作機・等你選一個答案')
})

test('標題列檢視模型：通話、喚醒、忙碌小標籤、群組人數只有 LINE 外觀才有；離線名單只給群組；看終端照給', () => {
  const f = friendOf('claude|idle|P|ok')
  const call = { show: true, displayOnly: false, disabled: false }
  assert.equal(narrowHeadView({ friend: f, skin: 'aero', call }).call, null)
  assert.deepEqual(narrowHeadView({ friend: f, skin: 'line', call }).call, { disabled: false })
  assert.deepEqual(narrowHeadView({ friend: f, skin: 'line', call: { ...call, disabled: true } }).call, { disabled: true })
  assert.equal(narrowHeadView({ friend: f, skin: 'line', call: { ...call, displayOnly: true } }).call, null, '只能看的視窗沒有通話鈕')
  assert.equal(narrowHeadView({ friend: f, skin: 'line', call: { ...call, show: false } }).call, null)
  const w = narrowHeadView({ friend: f, skin: 'line', call, wake: true })
  assert.equal(w.call, null, '可喚醒時通話鈕換成喚醒')
  assert.equal(w.wake, true)
  assert.equal(narrowHeadView({ friend: f, skin: 'aero', wake: true }).wake, false)
  assert.equal(narrowHeadView({ friend: friendOf('room|idle|P|ok'), skin: 'line', wake: true }).wake, false, '群組沒有喚醒')
  assert.equal(narrowHeadView({ friend: friendOf('claude|busy|P|ok'), skin: 'line' }).plate.busyTag, true)
  assert.equal(narrowHeadView({ friend: friendOf('claude|busy|P|ok'), skin: 'aero' }).plate.busyTag, false)
  assert.equal(narrowHeadView({ friend: friendOf('room|idle|P|ok', { psm: '5 人' }), skin: 'line' }).plate.count, '5 人')
  assert.equal(narrowHeadView({ friend: friendOf('room|idle|P|ok', { psm: '5 人' }), skin: 'aero' }).plate.count, '')
  const offline = { label: '2 人離線', aria: '2 人離線', title: '看名單', items: [{ key: 'a', label: '小明' }] }
  assert.equal(narrowHeadView({ friend: friendOf('room|idle|P|ok'), offline }).offline, offline)
  assert.equal(narrowHeadView({ friend: f, offline }).offline, null, '一對一沒有離線名單')
  const term = { label: '看終端', line: 'term', on: false }
  assert.equal(narrowHeadView({ friend: f, term }).term, term)
})

const headProps = (over = {}) => {
  const friend = over.friend ?? friendOf('claude|idle|P|ok', { psm: '寫測試' })
  return { friend, avatar: 'data:image/png;base64,AAAA', view: narrowHeadView({ friend, hasOps: true, ...over.args }), ...over.props }
}

test('標題列元件：返回箭頭、頭像 44、名字、狀態行、⋯ 都在，class 用手機樣式表現成的那一組', () => {
  const m = mountComponent(AsnPhoneChatHead, headProps())
  try {
    const root = m.find('header')
    assert.ok(root.classList.contains('m-head') && root.classList.contains('m-chathead') && root.classList.contains('m-plate-head'))
    const back = m.find('button.m-icon-btn.m-back')
    assert.equal(back.getAttribute('aria-label'), '回夥伴')
    assert.equal(back.querySelector('path').getAttribute('d'), 'M15 4.5L7.5 12 15 19.5')
    const pic = m.find('img.m-pic')
    assert.equal(pic.getAttribute('width'), '44')
    assert.equal(pic.getAttribute('height'), '44')
    assert.ok(pic.classList.contains('st-idle'))
    assert.equal(m.find('.m-head-tx .m-title').textContent.trim(), 'claude')
    assert.equal(m.find('.m-conn .m-conn-tx').textContent.replace(/\s+/g, ' ').trim().endsWith('寫測試'), true)
    const more = m.find('button.m-icon-btn.m-head-more')
    assert.equal(more.getAttribute('aria-label'), '更多操作')
    assert.deepEqual([...more.querySelectorAll('circle')].map(c => c.getAttribute('cx')), ['5', '12', '19'])
    assert.equal(m.find('img.m-plate-pic').getAttribute('width'), '28')
    assert.equal(m.find('b.m-plate-name').textContent, 'claude')
  } finally { m.unmount() }
})

test('標題列元件：點返回、名牌、⋯ 各發一次事件；名牌在沒有選單時不能按、⋯ 不出現', async () => {
  const m = mountComponent(AsnPhoneChatHead, headProps())
  try {
    await m.trigger(m.find('.m-back'), 'click')
    await m.trigger(m.find('.m-plate'), 'click')
    await m.trigger(m.find('.m-head-more'), 'click')
    assert.deepEqual(m.emitted().map(e => e[0]), ['back', 'more', 'more'])
  } finally { m.unmount() }
  const f = friendOf('claude|idle|P|ok')
  const n = mountComponent(AsnPhoneChatHead, headProps({ args: { hasOps: false } }))
  try {
    assert.equal(n.find('.m-plate').disabled, true)
    assertNoEl(n, '.m-head-more', '沒有選單項目不畫 ⋯')
    assert.equal(f.nick, 'claude')
  } finally { n.unmount() }
})

test('標題列元件：忙碌黃底與離線灰底的 class、群組的離線名單（開關、點人）、LINE 的通話與喚醒', async () => {
  const busy = mountComponent(AsnPhoneChatHead, headProps({ friend: friendOf('claude|busy|P|ok') }))
  try { assert.ok(busy.find('header').classList.contains('is-busy')) } finally { busy.unmount() }
  const off = mountComponent(AsnPhoneChatHead, headProps({ friend: friendOf('claude|offline|P|ok') }))
  try { assert.ok(off.find('header').classList.contains('is-offline')); assert.ok(off.find('.m-plate').classList.contains('is-offline')) } finally { off.unmount() }

  const roomF = friendOf('room|idle|P|ok', { psm: '3 人在線' })
  const offline = { label: '2 人離線', aria: '2 人離線，看名單', title: '看名單', items: [{ key: 'P/claude', label: '小明' }, { label: '還沒配對的人' }] }
  const closed = mountComponent(AsnPhoneChatHead, headProps({ friend: roomF, args: { friend: roomF, offline }, props: { offlineOpen: false } }))
  try {
    assert.equal(closed.find('.m-offline-btn').textContent.trim(), '2 人離線')
    assert.equal(closed.find('.m-offline-btn').getAttribute('aria-expanded'), 'false')
    assertNoEl(closed, '.m-offline-menu', '名單沒開不畫')
    await closed.trigger(closed.find('.m-offline-btn'), 'click')
    assert.deepEqual(closed.emitted('offline'), [[]])
  } finally { closed.unmount() }
  const open = mountComponent(AsnPhoneChatHead, headProps({ friend: roomF, args: { friend: roomF, offline }, props: { offlineOpen: true } }))
  try {
    const items = open.findAll('.m-offline-menu li')
    assert.deepEqual(items.map(li => li.textContent.trim()), ['小明', '還沒配對的人'])
    assert.equal(items[0].getAttribute('role'), 'button')
    assert.equal(items[0].getAttribute('aria-label'), '開啟和 小明 的對話')
    assert.equal(items[1].getAttribute('role'), null, '沒有 key 的只是文字，不能點')
    await open.trigger(items[0], 'click')
    assert.deepEqual(open.emitted('pick-offline').map(a => a[0].key), ['P/claude'])
    await open.trigger(open.find('.m-plus-back'), 'click')
    assert.equal(open.emitted('offline').length, 1, '點外面收起名單')
  } finally { open.unmount() }

  const call = { show: true, displayOnly: false, disabled: false }
  const line = mountComponent(AsnPhoneChatHead, headProps({ args: { skin: 'line', call } }))
  try {
    const btn = line.find('button.m-head-call')
    assert.equal(btn.getAttribute('aria-label'), '通話')
    await line.trigger(btn, 'click')
    assert.equal(line.emitted('call').length, 1)
  } finally { line.unmount() }
  const wake = mountComponent(AsnPhoneChatHead, headProps({ friend: friendOf('claude|offline|P|ok'), args: { skin: 'line', call, wake: true } }))
  try {
    assertNoEl(wake, 'button.m-head-call:not(.m-head-wake)', '可喚醒時沒有通話鈕')
    await wake.trigger(wake.find('button.m-head-wake'), 'click')
    assert.equal(wake.emitted('wake').length, 1)
    assert.equal(wake.find('button.m-head-wake').getAttribute('aria-label'), '喚醒')
  } finally { wake.unmount() }
  const term = mountComponent(AsnPhoneChatHead, headProps({ args: { term: { label: '看終端', line: 'term', on: true } } }))
  try {
    const b = term.find('button.m-head-term')
    assert.ok(b.classList.contains('on'))
    await term.trigger(b, 'click')
    assert.equal(term.emitted('term').length, 1)
  } finally { term.unmount() }
})

const sheetOf = (name, usage = null) => { const c = pick(name); return narrowOpsView({ friend: { ...c.friend, nick: '小花' }, ctx: c.ctx, usage }) }

test('⋯ 選單元件：標題是夥伴名字，順序是 用量 → 說明 → 管理項目 → 邀請／群組 → 取消', () => {
  const v = sheetOf('claude|idle|P|ok', { label: '用量' })
  const m = scopeToBody(mountComponent(AsnPhoneOpsSheet, { view: v }))
  try {
    assert.equal(m.find('h2.m-ops-h').textContent, '小花')
    assert.equal(m.find('section.m-ops-panel').getAttribute('aria-label'), '小花')
    assert.equal(m.find('section.m-ops-panel').getAttribute('role'), 'dialog')
    const kids = [...m.find('section.m-ops-panel').children].map(el => el.className.split(' ').filter(c => /^(m-ops-h|m-ops-shared|m-ops-item|m-ops-cancel|usage-menu-item)$/.test(c)).join('.'))
    assert.equal(kids[0], 'm-ops-h')
    assert.equal(kids[1], 'm-ops-item.usage-menu-item', '用量排在管理項目前面')
    assert.equal(kids[kids.length - 1], 'm-ops-cancel')
    const cancel = m.find('.m-ops-cancel')
    assert.match(cancel.className, /\basn-btn\b/, '取消用共用 AsnButton，不再自刻 m-btn（#3498 第 4 步定案）')
    assert.doesNotMatch(cancel.className, /\bm-btn\b/)
    assert.equal(cancel.textContent.trim(), '取消')
    const labels = m.findAll('.m-ops-item .m-opt-t').map(e => e.textContent)
    assert.deepEqual(labels, ['用量', ...v.rows.map(r => r.label), ...v.groups.map(g => g.label)])
  } finally { m.unmount() }
})

test('⋯ 選單元件：變灰的項目標 off、寫原因、按了不發事件；能按的發 pick（op／group／usage），取消與點外面發 close', async () => {
  const closedCase = CASES.find(c => narrowOpsView({ friend: c.friend, ctx: c.ctx }).rows.some(r => !r.ok && r.why))
  assert.ok(closedCase, '要有變灰且寫了原因的情境')
  const v = narrowOpsView({ friend: closedCase.friend, ctx: closedCase.ctx, usage: { label: '用量' } })
  const m = scopeToBody(mountComponent(AsnPhoneOpsSheet, { view: v }))
  try {
    const gray = v.rows.find(r => !r.ok && r.why)
    const btn = m.find(`button.m-ops-item.off[aria-describedby="ops-why-${gray.key}"]`)
    assert.ok(btn, '變灰的項目有 off 與 aria-describedby')
    assert.equal(btn.getAttribute('aria-disabled'), 'true')
    assert.equal(m.find(`#ops-why-${gray.key}`).textContent, gray.why)
    await m.trigger(btn, 'click')
    assert.deepEqual(m.emitted('pick'), [], '變灰的項目不發 pick')
    const ok = v.rows.find(r => r.ok)
    if (ok) {
      await m.trigger(m.findByText(ok.label, 'button.m-ops-item'), 'click')
      assert.deepEqual(m.emitted('pick').at(-1), [{ kind: 'op', key: ok.key }])
    }
    await m.trigger(m.find('.usage-menu-item'), 'click')
    assert.deepEqual(m.emitted('pick').at(-1), [{ kind: 'usage', key: 'usage' }])
    await m.trigger(m.find('.m-ops-cancel'), 'click')
    await m.trigger(m.find('.m-ops'), 'click')
    assert.equal(m.emitted('close').length, 2, '取消與點浮層外面都收')
    await m.trigger(m.find('.m-ops-panel'), 'click')
    assert.equal(m.emitted('close').length, 2, '點面板裡面不收')
  } finally { m.unmount() }
  const g = sheetOf('room|idle|P|ok')
  const r = scopeToBody(mountComponent(AsnPhoneOpsSheet, { view: g }))
  try {
    await r.trigger(r.findByText(g.groups[0].label, 'button.m-ops-item'), 'click')
    assert.deepEqual(r.emitted('pick'), [[{ kind: 'group', key: g.groups[0].key }]])
    assertNoEl(r, '.usage-menu-item', '沒有用量就不畫用量那一列')
  } finally { r.unmount() }
})

test('抽屜取消鈕圓角保持原樣：共用鈕預設 4，抽屜這一處給值（Aero 8、現代與 LINE 10）', () => {
  const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
  const kit = read('../../ui/themes/base/kit.css')
  assert.match(kit, /--btn-radius:4px;/)
  assert.match(kit, /\.asn-btn\{[^}]*border-radius:var\(--btn-radius\)/)
  assert.match(read('../../ui/themes/base/mobile.css'), /\.m-ops-cancel\{--btn-h:48px;--btn-radius:8px;min-height:48px\}/)
  assert.match(read('../../ui/themes/shared/skin-common.css'), /:root\[data-skin="modern"\] \.m-ops-cancel,:root\[data-skin="line"\] \.m-ops-cancel\{--btn-radius:10px\}/)
})
