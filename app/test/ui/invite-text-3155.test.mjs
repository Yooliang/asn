// #3155 邀請確認頁精簡文字：一對一只留「讓對方看到最近 N 則」一列＋預覽；群組只留一句；其餘收進「？」；畫面上不用「複製」。
// 真的掛載群組對話框（手機、電腦用的同一個 GroupSheet）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { AI_NOTE_HINT, AI_NOTE_LABEL, AI_NOTE_MAX, ASK_CARDS_LABEL, EXEC_CARDS_LABEL, INVITE_CARDS_EACH, INVITE_CARDS_HINT, INVITE_CARDS_LABEL, INVITE_CONSENT_NEEDED, INVITE_CONSENT_TEXT, PRIVACY_NOTE, createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { mountComponent } from '../helpers/render.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const FRIEND = { id: 'H/財務', node: 'H', agent: '財務', nick: '財務', status: 'online', device: '家用機' }
const LOG = [{ k: 'me', text: '清單整理好了嗎？', t: 1 }, { k: 'them', who: '財務', text: '整理好了。', t: 2 }]
const HELP = PRIVACY_NOTE
const NOTE_ROW = `${AI_NOTE_LABEL}0/${AI_NOTE_MAX}${AI_NOTE_HINT}`
const CARDS_ROW = `${INVITE_CARDS_LABEL}${INVITE_CARDS_EACH}${ASK_CARDS_LABEL}張${EXEC_CARDS_LABEL}張${INVITE_CARDS_HINT}`
const CONSENT_ROW = `${INVITE_CONSENT_TEXT}${INVITE_CONSENT_NEEDED}`

function mountSheet(log = LOG) {
  let flow
  const m = mountComponent(GroupSheet, Vue => {
    flow = createGroupFlow({
      api: createGroupApi(async (cmd, args) => (args.action === 'group_card_empty_list' ? { defaults: { ask: 10, exec: 3 } } : {})), copy: async () => {}, openRoom() {}, refreshRooms: async () => {},
      getFriends: () => [FRIEND], getRoom: () => undefined, logOf: () => log, reactive: Vue.reactive,
    })
    return { flow }
  })
  return { m: inBody(m), flow }
}
const inBody = m => ({ ...m, find: sel => m.find(sel, m.document.body), findAll: sel => m.findAll(sel, m.document.body) })
const bodyText = m => m.find('.gs-body').textContent.replace(/\s+/g, '')
const squash = s => s.replace(/\s+/g, '')

test('#3155 一對一：一列「讓對方看到最近 N 則」＋預覽，沒有長說明、不用「複製」；其餘收在「？」', async () => {
  const t = mountSheet()
  try {
    await t.flow.openInvite({ type: 'friend', friend: FRIEND }); await t.m.nextTick()
    assert.equal(bodyText(t.m), squash('讓對方看到最近則？我清單整理好了嗎？財務整理好了。' + NOTE_ROW + CARDS_ROW + CONSENT_ROW))
    assert.equal(t.m.find('.gs-seed input').value, '40')
    assert.deepEqual([t.m.find('.gs-askcards').value, t.m.find('.gs-execcards').value], ['10', '3'])
    t.m.find('.gs-seedrow .asn-help').click(); await t.m.nextTick()
    assert.equal(t.m.find('.gs-seedrow .asn-note').textContent.trim(), '原本的一對一對話不受影響；' + HELP)
    t.flow.setSeed(999); await t.m.nextTick()
    assert.equal(t.flow.state.seed, 50, '超過 50 照舊算 50')
  } finally { t.m.unmount() }
})

test('#3155 一對一本機沒有紀錄可預覽：那句也不用「複製」', async () => {
  const t = mountSheet([])
  try {
    t.flow.openInvite({ type: 'friend', friend: FRIEND }); await t.m.nextTick()
    assert.match(bodyText(t.m), /沒有可預覽的內容/)
    assert.doesNotMatch(bodyText(t.m), /複製/)
  } finally { t.m.unmount() }
})

test('#3155 群組：只有一句與「？」，隱私那句點了才出現', async () => {
  const t = mountSheet()
  try {
    await t.flow.openInvite({ type: 'room', roomId: 'g1' }); await t.m.nextTick()
    assert.equal(bodyText(t.m), squash('對方只看得到加入後的訊息。？' + NOTE_ROW + CARDS_ROW + CONSENT_ROW))
    t.m.find('.gs-seedrow .asn-help').click(); await t.m.nextTick()
    assert.equal(t.m.find('.gs-seedrow .asn-note').textContent.trim(), HELP)
  } finally { t.m.unmount() }
})

test('#3155 邀請頁「？」點開那行靠左（蓋過共用樣式的靠右）', () => {
  const css = fs.readFileSync(new URL('../../ui/themes/base/group.css', import.meta.url), 'utf8')
  assert.match(css, /\.gs-seedrow \.asn-help \+ \.asn-note\{justify-content:flex-start\}/)
})
