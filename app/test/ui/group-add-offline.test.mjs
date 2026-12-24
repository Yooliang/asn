// 群組帶夥伴進來：離線的夥伴也能登記進群組（前端這一半；後台放寬「只能帶在線夥伴」是另一張）。
//   ① 建立群組的勾選清單與成員與設定的「帶進來」清單，用同一個函式（aiRowInfo）標出裝置名與「離線」；
//   ② 帶進來失敗時，失敗訊息貼在按鈕列上方、不放在會捲動的內容區裡（清單一長，手機上就落在畫面外）；
//   ③ 文案：離線也能帶之後，「只能帶已上線、在線的夥伴」的說法是錯的。
// 資料：離線夥伴那一列走真路徑——後台 asn_relay_list 的 offline_agents 形狀 → buildFriends（畫面端真的建好友的函式）→ aiChoices。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { aiChoices, aiRowInfo, createGroupApi, groupErrorText } from '../../ui/lib/rooms/groups.mjs'
import { STATUS_NOTE } from '../../ui/lib/partner/partner-status.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { PID } from '../fake-relay.mjs'

// group-sheet.mjs 一載入就取 Vue（const { computed } = Vue）：先掛一個空元件，讓共用的那份 Vue 在全域，再載入它
// （之後 mountComponent 用的就是同一份 Vue，畫面會跟著 reactive 更新）
let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

// 後台名單的樣子：家用機（H）有一位在線的財務、一位已經關掉的審稿（離線列帶夥伴編號，#2729）
const MEMBERS = [{
  id: 'H', name: '家用機',
  agents: [{ name: '財務', status: 'idle', engine: 'claude', partner_id: PID('H', '財務') }],
  offline_agents: [{ name: '審稿', status: 'offline', online: false, engine: 'claude', partner_id: PID('H', '審稿') }],
}]
const friendsOf = () => buildFriends(MEMBERS, { selfNode: 'ME', selfName: 'ME-ASN' })
const HOST = { key: '~u:me', label: '牧陽', member_kind: 'human', role: 'owner', mine: true }
const ROOM = { id: 'g1', name: '財務小組', is_host: true, members: [HOST] }
const BAD_MEMBER = 'group_ai_add HTTP 400 bad_member'   // 用戶端 relay_group 失敗時丟出的字：動作名、HTTP 狀態、後台的錯誤代碼
const NEW_TEXT = '這位夥伴不在你的名單裡，帶不進來。'

// 假後台：記下每次呼叫；respond[動作] 可以是 Error（丟出）、函式（收 body、回結果）或物件
function setup({ friends = friendsOf(), reactive } = {}, respond = {}) {
  const calls = []
  const ref = { room: ROOM }
  const invoke = async (cmd, args) => {
    calls.push([cmd, args])
    const r = respond[args.action]
    if (r instanceof Error) throw r
    return typeof r === 'function' ? r(args.body, ref) : r ?? {}
  }
  const flow = createGroupFlow({
    api: createGroupApi(invoke), copy: async () => {}, openRoom() {}, refreshRooms: async () => {},
    getFriends: () => friends, getRoom: id => (id === ref.room.id ? ref.room : undefined), logOf: () => [], reactive,
  })
  return { flow, calls, ref }
}
// 真的掛載群組對話框（和手機、電腦用的同一個 GroupSheet）；flow 的狀態要是 Vue 的 reactive，畫面才會跟著變
function mountSheet(respond = {}, friends = friendsOf()) {
  let t
  const m = mountComponent(GroupSheet, Vue => { t = setup({ friends, reactive: Vue.reactive }, respond); return { flow: t.flow } })
  return { m: inBody(m), ...t }
}
const inBody = m => ({ ...m, find: sel => m.find(sel, m.document.body), findAll: sel => m.findAll(sel, m.document.body) })
const subsOf = el => [...el.querySelectorAll('.gs-sub')].map(x => [x.className, x.textContent.trim()])
const rowOf = (m, sel, name) => m.findAll(sel).find(x => x.textContent.includes(name))

test('aiRowInfo：離線的夥伴帶「離線」字、字取自夥伴狀態表；在線的沒有；裝置名照名單', () => {
  const rows = aiChoices(friendsOf())
  const on = rows.find(r => r.label === '財務'), off = rows.find(r => r.label === '審稿')
  assert.ok(on && off, '離線的夥伴也在可挑的清單裡')
  assert.equal(STATUS_NOTE.offline, '離線', '夥伴狀態表裡離線的灰字')
  assert.deepEqual(aiRowInfo(on), { device: '家用機', offline: false, offlineText: '' })
  assert.deepEqual(aiRowInfo(off), { device: '家用機', offline: true, offlineText: STATUS_NOTE.offline })
  assert.deepEqual(aiRowInfo(null), { device: '', offline: false, offlineText: '' }, '壞資料不炸')
})

test('離線夥伴那一列在好友資料裡有節點與名字，組得出「節點~視窗名」的鍵（前端不用修）', () => {
  const off = friendsOf().find(f => f.status === 'offline')
  assert.equal(off.node, 'H'); assert.equal(off.agent, '審稿'); assert.equal(off.device, '家用機')
  assert.equal(aiChoices([off])[0].key, 'H~審稿')
})

test('建立群組的勾選清單與「帶進來」清單：同一位夥伴標出一模一樣的裝置名與「離線」', async () => {
  const t = mountSheet()
  try {
    t.flow.openCreate(); await t.m.nextTick()
    const inCreate = subsOf(rowOf(t.m, '.gs-pick', '審稿'))
    t.flow.openManage('g1'); await t.m.nextTick()
    const inManage = subsOf(rowOf(t.m, '.gs-members li', '審稿'))
    assert.deepEqual(inManage, [['gs-sub', '家用機'], ['gs-sub off', STATUS_NOTE.offline]], '「帶進來」那列：離線字與裝置名都有')
    assert.deepEqual(inCreate, inManage, '兩處同一個寫法')
    assert.deepEqual(subsOf(rowOf(t.m, '.gs-members li', '財務')), [['gs-sub', '家用機']], '在線的夥伴只有裝置名，沒有離線字')
    t.flow.openCreate(); await t.m.nextTick()
    assert.deepEqual(subsOf(rowOf(t.m, '.gs-pick', '財務')), [['gs-sub', '家用機']])
  } finally { t.m.unmount() }
})

test('離線字只有一個來源：group-sheet 自己不寫「離線」，兩份清單都呼叫 aiRowInfo；aiRowInfo 的字取自 STATUS_NOTE', () => {
  const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '')
  const sheet = read('ui/lib/rooms/group-sheet.mjs'), groups = read('ui/lib/rooms/groups.mjs')
  assert.doesNotMatch(sheet, /離線/, '畫面檔不再自己寫離線字面值')
  assert.match(sheet, /aiRowInfo\(c\)/, '建立群組的勾選清單用它'); assert.match(sheet, /aiRowInfo\(a\)/, '「帶進來」清單用它')
  assert.match(groups, /export function aiRowInfo[\s\S]*?STATUS_NOTE\.offline/, '離線字取自夥伴狀態表')
})

test('名下沒有其他夥伴可帶時的說明：不再說「在線」（離線的也能帶）', async () => {
  const t = mountSheet({}, [])   // 名單上一位夥伴都沒有
  try {
    t.flow.openManage('g1'); await t.m.nextTick()
    const empty = rowOf(t.m, '.gs-empty', '帶進來')
    assert.ok(empty, '「帶進來」那一區有說明')
    assert.equal(empty.textContent.trim(), '你名下沒有其他夥伴可以帶進來。')
    assert.doesNotMatch(empty.textContent, /在線|已上線/)
  } finally { t.m.unmount() }
})

test('帶進來失敗（後台說這位不在名單裡）：顯示新文案、對話框不關、不再說「已上線」', async () => {
  const t = setup({}, { group_ai_add: new Error(BAD_MEMBER) })
  t.flow.openManage('g1')
  await t.flow.addAi('H~財務')
  assert.equal(t.flow.state.error, NEW_TEXT)
  assert.equal(t.flow.state.view, 'manage'); assert.equal(t.flow.state.busy, false)
  assert.deepEqual(t.flow.state.members.filter(m => m.kind === 'ai'), [], '失敗就沒有進成員名單')
  assert.equal(groupErrorText(BAD_MEMBER), NEW_TEXT)
  assert.doesNotMatch(NEW_TEXT, /已上線|在線/)
})

test('離線的夥伴經 addAi 帶進群組：送出「節點~視窗名」、成功後進成員名單並從可帶清單消失', async () => {
  const t = setup({}, {
    group_ai_add: (body, ref) => {
      ref.room = { ...ref.room, members: [...ref.room.members, ...body.keys.map(key => ({ key, label: '審稿', member_kind: 'ai', mine: true }))] }
      return { ok: true }
    },
  })
  t.flow.openManage('g1')
  const s = t.flow.state
  assert.ok(s.addable.some(a => a.key === 'H~審稿' && a.status === 'offline'), '離線的夥伴在「可帶進來」的清單裡')
  await t.flow.addAi('H~審稿')
  assert.deepEqual(t.calls.at(-1), ['relay_group', { action: 'group_ai_add', body: { room: 'g1', keys: ['H~審稿'] } }])
  assert.equal(s.error, ''); assert.equal(s.view, 'manage')
  assert.deepEqual(s.members.filter(m => m.kind === 'ai').map(m => m.label), ['審稿'], '成功後進了成員名單')
  assert.deepEqual(s.addable.map(a => a.label), ['財務'], '從可帶進來的清單消失，在線的還在')
})

// ---- 失敗訊息的位置：每個畫面（建立、邀請、加入、成員與設定）都貼在按鈕列上方，不在會捲動的內容區裡 ----
const FAILS = {
  create: { respond: { group_create: new Error('group_create HTTP 409 room_limit') }, drive: async f => { f.openCreate(); f.state.name = '財務小組'; await f.submitCreate() } },
  invite: { respond: { group_invite_create: new Error('group_invite_create HTTP 429 rate_limited') }, drive: async f => { f.openInvite({ type: 'room', roomId: 'g1' }); f.state.consent = true; await f.confirmInvite() } },
  join: { respond: {}, drive: async f => { f.openJoin(); f.state.input = '亂貼的東西'; await f.lookup() } },
  manage: { respond: { group_ai_add: new Error(BAD_MEMBER) }, drive: async f => { f.openManage('g1'); await f.addAi('H~審稿') } },
}
for (const [view, c] of Object.entries(FAILS)) {
  test(`失敗訊息固定貼在按鈕列上方、不在可捲動的內容區裡：${view} 畫面`, async () => {
    const t = mountSheet(c.respond)
    try {
      await c.drive(t.flow); await t.m.nextTick()
      assert.equal(t.flow.state.view, view, '對話框還開著')
      const err = t.m.find('.gs-status')
      assert.ok(err && err.textContent.trim(), '看得到失敗訊息')
      assert.equal(err.getAttribute('role'), 'status')
      const body = t.m.find('.gs-body'), foot = t.m.find('.gs-foot')
      assert.ok(!body.contains(err), '不在 .gs-body（會捲動的內容區）裡面')
      assert.ok(err.parentElement === body.parentElement, '跟內容區、按鈕列同一層')
      assert.ok(err.previousElementSibling === body, '緊接在內容區後面')
      assert.ok(err.nextElementSibling === foot, '緊接在按鈕列前面')
    } finally { t.m.unmount() }
  })
}

test('樣式：失敗訊息不跟著內容區捲動也不被壓扁（flex:none），內容區才是會捲動的那塊', () => {
  const css = fs.readFileSync(new URL('../../ui/themes/base/group.css', import.meta.url), 'utf8')
  assert.match(css, /\.gs-status\{[^}]*flex:none[^}]*\}/)
  assert.match(css, /\.gs-body\{[^}]*overflow-y:auto[^}]*\}/)
})
