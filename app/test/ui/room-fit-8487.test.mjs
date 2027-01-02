import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as groups from '../../ui/lib/rooms/groups.mjs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { roomLog } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import probe, { ROOM_NARROW_MSGS, ROOM_NARROW_ROOM } from '../smoke/probes/roomNarrow.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const NAMES = ['每日營收報表整理助理甲', '每日營收報表整理助理乙']
const DEVICE = 'DESKTOP-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const FRIENDS = NAMES.map((agent, i) => ({ id: `Q/${agent}`, node: 'Q', agent, nick: agent, status: i ? 'online' : 'offline', device: DEVICE }))
const ROOM = { id: 'g1', name: '財務小組', is_host: true, members: [
  { key: '~u:me', label: '小明', member_kind: 'human', role: 'owner', host: true, mine: true },
  { key: 'x:00000000-0000-4000-8000-000000000101', label: '阿華', member_kind: 'human' },
] }
const css = rel => fs.readFileSync(new URL(`../../ui/themes/${rel}`, import.meta.url), 'utf8')

function mountSheet() {
  let flow
  const calls = []
  const m = mountComponent(GroupSheet, Vue => {
    flow = createGroupFlow({
      api: groups.createGroupApi(async (cmd, args) => { calls.push(args?.action ?? cmd); return {} }), copy: async () => {}, openRoom() {}, refreshRooms: async () => {},
      getFriends: () => FRIENDS, getRoom: id => (id === ROOM.id ? ROOM : undefined), logOf: () => [], reactive: Vue.reactive,
    })
    return { flow }
  })
  const panel = () => m.document.body.querySelector('.gs-panel')
  const button = (text, from = panel()) => [...from.querySelectorAll('button')].find(b => b.textContent.trim() === text)
  return { m, flow, calls, panel, button }
}

test('#8487 退出群組：問話用共用的原位確認，放在清單外面、按鈕列上面；取消在左、退出在右，原本那顆「完成」留在原位', async () => {
  const t = mountSheet()
  try {
    t.flow.openManage('g1'); await t.m.nextTick()
    await t.m.trigger(t.button('退出群組'), 'click'); await t.m.nextTick()
    const ask = t.panel().querySelector('.asn-confirm')
    assert.ok(ask, '用共用的 AsnConfirm 問')
    assert.match(ask.textContent, /你和你帶進來的夥伴都會一起退出/)
    assert.ok(!ask.closest('.gs-body'), '不能放在會捲動的清單裡，否則在清單最底下看不到')
    assert.ok(ask.parentElement.nextElementSibling.classList.contains('gs-foot'), '緊接在按鈕列上面')
    assert.deepEqual([...ask.querySelectorAll('button')].map(b => b.textContent.trim()), ['先不要', '退出群組'])
    const foot = [...t.panel().querySelectorAll('.gs-foot button')]
    assert.deepEqual(foot.map(b => b.textContent.trim()), ['退出群組', '完成'], '按鈕列不換位置，「完成」那格不會變成退出')
    assert.equal(foot[0].disabled, true, '已經在問了，按鈕列那顆不能再按')
  } finally { t.m.unmount() }
})

test('#8487 退出群組：按「先不要」收起問話、不退出；按 Esc 只收問話，對話框還在；按「退出群組」才真的退出', async () => {
  const t = mountSheet()
  try {
    t.flow.openManage('g1'); await t.m.nextTick()
    const ask = async () => { await t.m.trigger(t.button('退出群組'), 'click'); await t.m.nextTick(); return t.panel().querySelector('.asn-confirm') }
    await t.m.trigger(t.button('先不要', await ask()), 'click')
    assertNoEl(t.panel(), '.asn-confirm', '問話收起來')
    await ask()
    await t.m.trigger(t.m.document.body, 'keydown', { key: 'Escape' })
    assertNoEl(t.panel(), '.asn-confirm', 'Esc 收起問話')
    assert.equal(t.flow.state.view, 'manage', '對話框還在')
    assert.equal(t.calls.filter(c => /leave/.test(c)).length, 0, '還沒退出')
    await t.m.trigger(t.button('退出群組', await ask()), 'click'); await t.m.nextTick()
    assert.equal(t.calls.filter(c => /leave/.test(c)).length, 1, `真的送出退出：${t.calls}`)
  } finally { t.m.unmount() }
})

test('#8487 帶自己的 AI 進來與建立群組：名字和電腦名稱、離線包在同一欄，按鈕在欄外；成員與設定的真人列也一樣', async () => {
  const t = mountSheet()
  try {
    t.flow.openManage('g1'); await t.m.nextTick()
    const rows = [...t.panel().querySelectorAll('.gs-members li')].filter(li => t.button('帶進來', li))
    assert.deepEqual(rows.map(li => li.querySelector('.gs-who > .gs-name').textContent).sort(), [...NAMES].sort())
    for (const li of rows) {
      assert.equal(li.querySelector('.gs-who > .gs-sub').textContent, DEVICE)
      assert.ok(!t.button('帶進來', li).closest('.gs-who'), '按鈕不跟名字擠同一欄')
    }
    assert.ok(rows.some(li => li.querySelector('.gs-who > .gs-sub.off')), '離線字也在同一欄')
    const human = [...t.panel().querySelectorAll('.gs-members li')].find(li => li.textContent.includes('小明'))
    assert.deepEqual([...human.querySelectorAll('.gs-who > .gs-badge')].map(b => b.textContent), ['主持人', '你'])
    t.flow.close(); t.flow.openCreate(); await t.m.nextTick()
    const picks = [...t.panel().querySelectorAll('.gs-pick')]
    assert.equal(picks.length, NAMES.length)
    for (const p of picks) assert.equal(p.querySelector('.gs-who > .gs-sub').textContent, DEVICE)
  } finally { t.m.unmount() }
})

test('#8487 成員與設定的名字、剩幾張一律換行，不准截成刪節號', () => {
  const group = css('base/group.css')
  for (const sel of ['.gs-members .gs-name', '.gs-pick-name', '.gs-who']) {
    const rule = group.split('\n').find(l => l.startsWith(`${sel}{`))
    assert.ok(rule, `找不到 ${sel}`)
    assert.doesNotMatch(rule, /nowrap|ellipsis/, sel)
  }
})

test('#8487 冒煙情境：320、360、390 寬與矮的電腦視窗，三套外觀都用真瀏覽器量這六件事', () => {
  const names = [320, 360, 390, 900].flatMap(w => ['aero', 'modern', 'line'].map(s => `list-room-fit-${w}-${s}`))
  assert.deepEqual(probe.scenarios.map(s => s.name), names)
  for (const s of probe.scenarios) {
    assert.equal(s.probe.roomNarrow.floats, !!s.state.skin, `${s.name}：現代、LINE 外觀才有離線名單`)
    const source = probe.source(s.probe)
    for (const what of ['離線名單超出畫面', '蓋住最後一則', '引用只看得到名字', '引用把短名字截掉了', '字疊在一起', '剩幾張被切掉', '鈕被推出畫面', '原本「完成」的位置']) assert.ok(source.includes(what), what)
  }
})

test('#8487 冒煙資料：引用長名字和短名字各一則，離線成員有一位名字很長、一位名字很短', () => {
  const authors = roomLog(ROOM_NARROW_MSGS, ['me'], []).filter(m => m.reply).map(m => m.reply.author)
  assert.ok(authors.some(a => a.length > 40) && authors.includes('小寶'), authors.join('、'))
  const off = ROOM_NARROW_ROOM.members.filter(m => m.online === false).map(m => m.name)
  assert.ok(off.some(n => n.length > 40) && off.includes('小寶'), off.join('、'))
})
