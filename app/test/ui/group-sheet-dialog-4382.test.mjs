import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as groups from '../../ui/lib/rooms/groups.mjs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const FRIEND = { id: 'H/財務', node: 'H', agent: '財務', nick: '財務', status: 'online', device: '家用機' }
const ROOM = { id: 'g1', name: '財務小組', is_host: true, members: [{ key: '~u:me', label: '牧陽', member_kind: 'human', role: 'owner', mine: true }] }
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')

function mountSheet() {
  let flow
  const m = mountComponent(GroupSheet, Vue => {
    flow = createGroupFlow({
      api: groups.createGroupApi(async () => ({})), copy: async () => {}, openRoom() {}, refreshRooms: async () => {},
      getFriends: () => [FRIEND], getRoom: id => (id === ROOM.id ? ROOM : undefined), logOf: () => [], reactive: Vue.reactive,
    })
    return { flow }
  })
  return { m, flow }
}
const panelOf = m => m.document.body.querySelector('.dlg-back > .dlg.gs-panel')
const reopen = async (t, open) => { open(t.flow); await t.m.nextTick() }

test('#4382 群組對話框的外殼是共用 AsnDialog：搬到 body、標題與 ✕ 在共用標題列，沒有自刻的遮罩、面板、標題列', async () => {
  const t = mountSheet()
  try {
    await reopen(t, f => f.openCreate())
    const panel = panelOf(t.m)
    assert.ok(panel, '面板是共用對話框 .dlg，帶 gs-panel')
    assert.equal(panel.getAttribute('role'), 'dialog')
    assert.equal(panel.getAttribute('aria-label'), '建立群組')
    assert.equal(panel.querySelector('.dlg-head h3').textContent.trim(), '建立群組')
    assert.ok(panel.querySelector('.dlg-head .dlg-x'), '關閉鈕是共用的 ✕')
    assert.ok(panel.querySelector('.dlg-body > .gs-body') && panel.querySelector('.dlg-body > .gs-foot'), '內容區與按鈕列放在共用外殼裡')
    for (const sel of ['.gs-back', '.gs-head', '.gs-title', '.gs-x']) assertNoEl(t.m.document.body, sel, `沒有自刻的 ${sel}`)
    assert.equal(t.m.document.body.querySelectorAll('[role="dialog"]').length, 1, '只有一層對話框')
  } finally { t.m.unmount() }
})

test('#4382 Esc、點遮罩、按 ✕ 都照 AsnDialog 的規矩收掉群組對話框', async () => {
  const t = mountSheet()
  try {
    await reopen(t, f => f.openJoin())
    await t.m.trigger(t.m.document.body, 'keydown', { key: 'Escape' })
    assert.equal(t.flow.state.view, '', '焦點不在對話框裡按 Esc 也收掉')
    await reopen(t, f => f.openManage('g1'))
    assert.equal(panelOf(t.m).getAttribute('aria-label'), '財務小組：成員與設定')
    await t.m.trigger(panelOf(t.m), 'mousedown')
    assert.equal(t.flow.state.view, 'manage', '點框裡面不收')
    await t.m.trigger(panelOf(t.m).parentElement, 'mousedown')
    assert.equal(t.flow.state.view, '', '點遮罩收掉')
    await reopen(t, f => f.openCreate())
    await t.m.trigger(panelOf(t.m).querySelector('.dlg-x'), 'click')
    assert.equal(t.flow.state.view, '', '按 ✕ 收掉')
    assertNoEl(t.m.document.body, '.dlg-back', '收掉後外殼整個不在')
  } finally { t.m.unmount() }
})

test('#4382 隱私說明只有一個常數：建立、邀請「？」、加入、成員與設定用的都是 PRIVACY_NOTE', async () => {
  assert.equal(groups.PRIVACY_NOTE, '群組內的人與他們的 AI 都看得到你在群組說的話。')
  assert.ok(!('INVITE_HELP' in groups), 'groups.mjs 不再有第二個隱私說明常數')
  const said = Object.values(groups).filter(v => typeof v === 'string' && v.includes('看得到你在群組說的話'))
  assert.equal(said.length, 1, 'groups.mjs 只有一句隱私說明')
  const sheet = read('../../ui/lib/rooms/group-sheet.mjs')
  assert.doesNotMatch(sheet, /INVITE_HELP|看得到你在群組說的話/)
  assert.equal((sheet.match(/PRIVACY_NOTE/g) ?? []).length, 7, '匯入一次、交給樣板一次、樣板裡五處')

  const t = mountSheet()
  const notes = () => [...t.m.document.body.querySelectorAll('.gs-body .gs-note')].map(n => n.textContent.trim())
  const help = async () => {
    t.m.document.body.querySelector('.gs-seedrow .asn-help').click(); await t.m.nextTick()
    return t.m.document.body.querySelector('.gs-seedrow .asn-note').textContent.trim()
  }
  try {
    await reopen(t, f => f.openCreate())
    assert.ok(notes().includes(groups.PRIVACY_NOTE), '建立')
    await reopen(t, f => f.openManage('g1'))
    assert.ok(notes().includes(groups.PRIVACY_NOTE), '成員與設定')
    await reopen(t, f => f.openInvite({ type: 'room', roomId: 'g1' }))
    assert.equal(await help(), groups.PRIVACY_NOTE, '邀請進群組的「？」')
    t.flow.close(); await reopen(t, f => f.openInvite({ type: 'friend', friend: FRIEND }))
    assert.equal(await help(), '原本的一對一對話不受影響；' + groups.PRIVACY_NOTE, '一對一邀請的「？」')
  } finally { t.m.unmount() }
})
