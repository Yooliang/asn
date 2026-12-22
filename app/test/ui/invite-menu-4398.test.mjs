import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { scopeToBody } from '../helpers/sheet-pull.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { narrowOpsView } from '../../ui/lib/roster/narrow-chat-view.mjs'
import { AsnPhoneOpsSheet } from '../../ui/parts/phone-frame.mjs'
import { chatGroupItems, groupMenuItems, moreMenuItems, opsMenuItems } from '../../ui/lib/chat/actionbar.mjs'
import { INVITE_MENU_LABEL, INVITE_MENU_NOTE, createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { cases } from '../partner-menu-cases.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const read = rel => fs.readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8')
const one = cases()[0]
const INVITE = { key: 'invite', label: '邀請成員', note: 'ASN 使用者或 LINE 用戶都從這裡邀' }

test('#4398 邀請入口只有一項「邀請成員」，下面一行說 ASN 與 LINE 都從這裡邀；一對一、群組、電腦「更多」同一份', () => {
  assert.deepEqual([INVITE_MENU_LABEL, INVITE_MENU_NOTE], [INVITE.label, INVITE.note])
  assert.deepEqual(groupMenuItems({ room: true })[0], INVITE)
  assert.deepEqual(opsMenuItems(one.friend), [INVITE])
  assert.deepEqual(chatGroupItems(one.friend), [INVITE])
  const more = moreMenuItems(one.friend, { ops: one.ctx }).filter(i => i.key === 'invite')
  assert.deepEqual(more.map(i => [i.label, i.note]), [[INVITE.label, INVITE.note]])
  assert.equal([...groupMenuItems({ room: true }), ...opsMenuItems(one.friend)].filter(i => /LINE|ASN 使用者/.test(i.label)).length, 0, '不拆成兩項')
})

test('#4398 手機「⋯」的邀請成員那一列畫出說明', () => {
  const view = narrowOpsView({ friend: one.friend, ctx: one.ctx })
  const sheet = scopeToBody(mountComponent(AsnPhoneOpsSheet, { view }))
  try {
    const row = sheet.findAll('.m-ops-item').find(b => b.querySelector('.m-opt-t')?.textContent.trim() === INVITE.label)
    assert.ok(row, '手機選單要有「邀請成員」')
    assert.equal(row.querySelector('.m-opt-desc')?.textContent.trim(), INVITE.note)
  } finally { sheet.unmount() }
})

test('#4398 電腦的選單與名單右鍵群組選單也畫說明；邀請對話框的標題是「邀請成員」', async () => {
  const ab = read('ui/lib/chat/actionbar.mjs')
  assert.equal((ab.match(/<small class="ab-idle" v-else-if="it\.note">\{\{ it\.note \}\}<\/small>/g) ?? []).length, 2, '「管理」與「更多」兩個選單都畫 note')
  assert.match(read('ui/pages/list/list.html'), /<li v-for="it in roomMenuItems"[^\n]*<small class="ab-idle" v-if="it\.note">\{\{ it\.note \}\}<\/small>/)
  let flow
  const m = mountComponent(GroupSheet, Vue => {
    flow = createGroupFlow({
      api: createGroupApi(async () => ({})), copy: async () => {}, openRoom() {}, refreshRooms: async () => {},
      getFriends: () => [], getRoom: () => undefined, logOf: () => [], reactive: Vue.reactive,
    })
    return { flow }
  })
  try {
    flow.openInvite({ type: 'room', roomId: 'g1' }); await m.nextTick()
    assert.match(m.document.body.textContent, new RegExp(INVITE.label))
    assert.doesNotMatch(m.document.body.textContent, /邀請別人加入/)
  } finally { m.unmount() }
})
