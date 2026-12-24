import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GROUP_DIMS, NO_PROJECT_KEY, TAB_DIMS, groupItems, groupOrderRows, loadDims, normalizeDims, pageTabs, placeGroups, projectGroupKey, withGroupDim, withTabDim } from '../../ui/lib/roster/dims.mjs'
import { groupHeading, groupUnread } from '../../ui/lib/roster/tabs.mjs'
import { EMPTY_PINS } from '../../ui/lib/chat/chat-pins.mjs'
import { rosterOrder, rosterShownGroups } from '../../ui/lib/chat/search.mjs'
import { withPinnedGroup } from '../../ui/lib/roster/pinned-group.mjs'
import { projectRoomRows } from '../../ui/lib/roster/project-rows.mjs'
import { projectView } from '../../ui/lib/roster/projects.mjs'
import { withArchivedGroup } from '../../ui/lib/partner/archive.mjs'
import { injectPendingGroups, pendingFriend } from '../../ui/lib/partner/partner.mjs'
import { AsnLookPanel, lookItems } from '../../ui/parts/look-panel.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { mountComponent } from '../helpers/render.mjs'

const NOW = 1_800_000_000_000, HOUR = 3_600_000
const pid = i => `p_${String(i).padStart(20, '0')}`
const friend = (i, nick, extra = {}) => ({ id: `H/${pid(i)}`, node: 'H', device: '家用', nick, status: 'online', activity: 'idle', engine: 'claude', unread: 0, lastAt: 0, ...extra })
const amy = friend(1, '阿明', { unread: 2, activity: 'active' }), bob = friend(2, '小波', { node: 'W', id: `W/${pid(2)}`, engine: 'grok' }), cat = friend(3, '小貓'), dan = friend(4, '阿丹', { status: 'offline', activity: 'offline' })
const roomRow = (id, name, at, unread = 0) => ({ chatId: `room:${id}`, name, count: 3, unread, last: '最後一句', at })
const rooms = projectRoomRows([roomRow('g1', '產品小組', NOW - HOUR, 1), roomRow('g2', '舊群組', NOW - 9 * HOUR)], NOW)
const state = { projects: [{ id: 'asnasn', name: 'ASN', born: 1, at: 1 }, { id: 'client', name: '客戶', born: 2, at: 2 }, { id: 'empty1', name: '空的', born: 3, at: 3 }], removed: [], rev: 1, members: [{ chat: amy.id, project: 'asnasn', at: 1 }, { chat: 'room:g1', project: 'asnasn', at: 1 }, { chat: bob.id, project: 'client', at: 1 }] }
const shown = (o = {}) => rosterShownGroups([amy, bob, cat, dan], { tabDim: 'none', tabKey: null, groupDim: 'project', selfNode: 'H', selfName: '家用', nodeNames: null, deviceOrder: [], groupOrder: [], query: '', plainText: s => s, pins: EMPTY_PINS, sortBy: 'name', searchKey: null, projects: projectView(state, []), rooms, ...o })
const plan = groups => groups.map(g => [g.label, g.items.map(f => f.nick)])

test('分頁依、分組依兩排：不分在最前面，專案只在分組依、放最後；存檔值不變', () => {
  assert.deepEqual(TAB_DIMS.map(d => d.label), ['不分頁', '活躍度', '廠商', '設備'])
  assert.deepEqual(GROUP_DIMS.map(d => d.label), ['不分組', '活躍度', '廠商', '設備', '專案'])
  assert.equal(normalizeDims({ tabDim: 'project' }).tabDim, 'device')
  for (const k of ['none', 'status', 'engine', 'device', 'project']) assert.equal(loadDims({ tabDim: 'none', groupDim: k }).groupDim, k)
  assert.equal(withTabDim({ tabDim: 'device', groupDim: 'project', groupPicked: true }, 'status').groupDim, 'project')
  assert.deepEqual(withGroupDim({ tabDim: 'device' }, 'project'), { groupDim: 'project', groupPicked: true })
})

test('分組依專案：每個專案一段，沒放的收在未分類固定最後，空的專案不顯示，標題是名字和人數', () => {
  const g = shown()
  assert.deepEqual(plan(g), [['ASN', ['阿明', '產品小組']], ['客戶', ['小波']], ['未分類', ['小貓', '舊群組', '阿丹']]].map(([l, n]) => [l, [...n].sort((a, b) => a.localeCompare(b, 'zh-Hant'))]))
  assert.deepEqual(g.map(groupHeading), ['ASN（2）', '客戶（1）', '未分類（3）'])
  assert.equal(groupUnread(g[0]), 3)
  assert.deepEqual(g.map(x => x.key), [projectGroupKey('asnasn'), projectGroupKey('client'), NO_PROJECT_KEY])
  assert.deepEqual(plan(shown({ projects: projectView(state, ['client', 'asnasn']) })).map(x => x[0]), ['客戶', 'ASN', '未分類'])
})

test('寬版分頁依設備：每一頁都看得到專案裡的群組；分頁依狀態照 8 小時算活躍', () => {
  assert.deepEqual(plan(shown({ tabDim: 'device', tabKey: 'W' })), [['ASN', ['產品小組']], ['客戶', ['小波']], ['未分類', ['舊群組']]])
  assert.deepEqual(plan(shown({ tabDim: 'status', tabKey: 'active' })), [['ASN', ['阿明', '產品小組']]])
  assert.deepEqual(plan(shown({ tabDim: 'status', tabKey: 'idle' })), [['客戶', ['小波']], ['未分類', ['小貓', '舊群組']]])
  assert.deepEqual(plan(shown({ tabDim: 'status', tabKey: 'offline' })), [['未分類', ['阿丹']]])
})

test('分頁依狀態：群組也算進它所在那一頁的頁籤，紅點和變淡跟頁面內容一致；別種分頁不重複算', () => {
  const list = [bob, dan], tabs = (dim, o = {}) => pageTabs(list, dim, { selfNode: 'H', rooms: projectRoomRows([roomRow('g1', '產品小組', NOW - HOUR), roomRow('g2', '舊群組', NOW - 9 * HOUR, 2)], NOW), ...o }).all
  const at = key => tabs('status').find(t => t.key === key)
  assert.deepEqual([at('active').empty, at('active').total, at('active').unread], [false, 1, 0])
  assert.deepEqual([at('idle').total, at('idle').unread], [2, 2])
  assert.equal(tabs('status', { rooms: [] }).find(t => t.key === 'active').empty, true)
  for (const dim of ['device', 'engine', 'none']) assert.equal(tabs(dim).reduce((n, t) => n + t.unread, 0), 0)
})

test('搜尋也找得到群組，照樣分在專案裡', () => {
  assert.deepEqual(plan(shown({ query: '小組' })), [['ASN', ['產品小組']]])
})

test('釘選又在專案裡的兩段都有；沒放專案的只在釘選；換成別的分組只剩釘選那份；釘選的群組不進釘選', () => {
  const pins = { ...EMPTY_PINS, pins: [amy.id, cat.id, 'room:g1'].map((id, i) => ({ id, at: i + 1 })) }
  const at = groupDim => plan(withPinnedGroup(placeGroups(shown({ groupDim, pins, sortBy: 'recent', ...(groupDim === 'project' ? {} : { rooms: [] }) }), []), pins, rosterOrder(pins, 'recent')))
  const byProject = at('project')
  assert.deepEqual(byProject[0], ['釘選', ['小貓', '阿明']].map((x, i) => (i ? [...x].sort((a, b) => a.localeCompare(b, 'zh-Hant')) : x)))
  assert.deepEqual([...byProject.find(g => g[0] === 'ASN')[1]].sort(), ['產品小組', '阿明'].sort())
  assert.equal(byProject.find(g => g[0] === '未分類')[1].includes('小貓'), false)
  assert.equal(at('device').filter(g => g[1].includes('阿明')).length, 1)
})

test('剛開啟的視窗：分組依專案進未分類、分組依廠商進那個廠商，不另外冒出待處理', () => {
  const p = pendingFriend({ node: 'H', device: '家用', name: '新的', profileId: 'gemini', mode: 'window' })
  const by = injectPendingGroups(shown(), [p], 'project')
  assert.equal(by.at(-1).key, NO_PROJECT_KEY)
  assert.equal(by.at(-1).items[0].nick, '新的')
  const only = injectPendingGroups([], [p], 'project')
  assert.deepEqual(plan(only), [['未分類', ['新的']]])
  const eng = injectPendingGroups(groupItems([amy], 'engine', {}), [p, { ...p, id: 'x', nick: '第二個' }], 'engine')
  assert.deepEqual(plan(eng), [['Claude', ['阿明']], ['Gemini', ['新的', '第二個']]])
  assert.equal(injectPendingGroups(groupItems([amy], 'status', {}), [p], 'status')[0].label, '待處理')
})

test('已封存照舊在最後；分組依專案時組的先後只列專案，存檔裡別種分組的位置不動', () => {
  const order = ['__archived', 'unread', 'status:idle']
  const g = placeGroups(withArchivedGroup(shown(), [{ ...dan, archived: true }]), order)
  assert.equal(g.at(-1).kind, 'archived')
  assert.deepEqual(groupOrderRows('project', order, { rooms: true, projects: projectView(state, []) }).map(r => r.label), ['ASN', '客戶', '空的'])
  assert.deepEqual(groupOrderRows('project', order), [])
})

test('外觀頁：分組依專案列出專案上下鈕，按了送出專案的先後；沒有專案時說怎麼新增', async () => {
  const values = { skin: 'aero', frame: 'custom', mode: 'merged', dpMode: 'right', toolbar: 'bottom', bubble: 'color', tabDim: 'device', groupDim: 'project', groupPicked: true, groupOrder: [], sortBy: 'recent', projects: [{ id: 'asnasn', name: 'ASN' }, { id: 'client', name: '客戶' }] }
  const m = mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, true), skin: 'aero', layout: 'split', values })
  try {
    assert.deepEqual(m.findAll('.asn-look-order-row').map(r => r.querySelector('span').textContent), ['ASN', '客戶'])
    await m.trigger(m.find('[aria-label="客戶往上移"]'), 'click')
    assert.deepEqual(m.emitted('pick').at(-1)[0], { key: 'projectOrder', value: ['client', 'asnasn'] })
  } finally { m.unmount() }
  const none = mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, true), skin: 'aero', layout: 'stack', values: { ...values, projects: [] } })
  try {
    assert.equal(none.findAll('.asn-look-order-row').length, 0)
    assert.match(none.find('.asn-look-order').textContent, /移到專案/)
  } finally { none.unmount() }
})
