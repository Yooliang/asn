import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { AI_NOTE_HINT, AI_NOTE_LABEL, AI_NOTE_MAX, INVITE_CARDS_HINT, INVITE_CONSENT_NEEDED, INVITE_CONSENT_TEXT, PRIVACY_NOTE, createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const FRIEND = { id: 'H/財務', node: 'H', agent: '財務', nick: '財務', status: 'online', device: '家用機' }
const LOG = [{ k: 'me', text: '清單整理好了嗎？', t: 1 }, { k: 'them', who: '財務', text: '整理好了。', t: 2 }]
const HELP = PRIVACY_NOTE
const NOTE_ROW = `${AI_NOTE_LABEL}？0/${AI_NOTE_MAX}`
const CARDS_ROW = '額度詢問10張、執行3張？設定'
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

const helpOf = async (m, label) => {
  const b = m.findAll('.gs-body .asn-help').find(e => e.getAttribute('aria-label') === label)
  assert.ok(b, `有「${label}」的問號`)
  b.click(); await m.nextTick()
  const text = m.find('.gs-body .asn-help + .asn-note').textContent.trim()
  b.click(); await m.nextTick()
  return text
}
const lineBtn = (m, text) => m.findAll('.gs-line button').find(b => b.textContent.trim() === text)

test('#9247 一對一：備註、額度、最近幾則、同意四行；張數和實際的對話按了才展開，說明都在「？」', async () => {
  const t = mountSheet()
  try {
    await t.flow.openInvite({ type: 'friend', friend: FRIEND }); await t.m.nextTick()
    assert.equal(bodyText(t.m), squash(NOTE_ROW + CARDS_ROW + '讓對方看到最近40則？查看' + CONSENT_ROW))
    for (const sel of ['.gs-askcards', '.gs-execcards', '.gs-seedlist', '.gs-num']) assertNoEl(t.m, sel, '一打開先收著')
    assert.equal(await helpOf(t.m, '身分備註說明'), AI_NOTE_HINT)
    assert.equal(await helpOf(t.m, '額度說明'), INVITE_CARDS_HINT)
    assert.equal(await helpOf(t.m, '說明'), '原本的一對一對話不受影響；' + HELP)

    const set = lineBtn(t.m, '設定')
    assert.equal(set.getAttribute('aria-expanded'), 'false')
    set.click(); await t.m.nextTick()
    assert.equal(set.getAttribute('aria-expanded'), 'true')
    assert.deepEqual([t.m.find('.gs-askcards').value, t.m.find('.gs-execcards').value], ['10', '3'])
    set.click(); await t.m.nextTick()
    assertNoEl(t.m, '.gs-askcards', '再按一次收起來')

    lineBtn(t.m, '查看').click(); await t.m.nextTick()
    assert.equal(t.m.find('.gs-seedlist').textContent.replace(/\s+/g, ''), '我清單整理好了嗎？財務整理好了。')
    assert.equal(t.m.find('.gs-num').value, '40')
    t.flow.setSeed(999); await t.m.nextTick()
    assert.equal(t.flow.state.seed, 50, '超過 50 照舊算 50')
    assert.match(bodyText(t.m), /讓對方看到最近50則/, '那一行跟著改')
  } finally { t.m.unmount() }
})

test('#9247 關掉再開：展開過的先收回去', async () => {
  const t = mountSheet()
  try {
    await t.flow.openInvite({ type: 'friend', friend: FRIEND }); await t.m.nextTick()
    lineBtn(t.m, '設定').click(); lineBtn(t.m, '查看').click(); await t.m.nextTick()
    t.flow.close(); await t.m.nextTick()
    await t.flow.openInvite({ type: 'friend', friend: FRIEND }); await t.m.nextTick()
    for (const sel of ['.gs-askcards', '.gs-seedlist']) assertNoEl(t.m, sel)
  } finally { t.m.unmount() }
})

test('#3155 一對一本機沒有紀錄可預覽：那句也不用「複製」', async () => {
  const t = mountSheet([])
  try {
    t.flow.openInvite({ type: 'friend', friend: FRIEND }); await t.m.nextTick()
    lineBtn(t.m, '查看').click(); await t.m.nextTick()
    assert.match(bodyText(t.m), /沒有可預覽的內容/)
    assert.doesNotMatch(bodyText(t.m), /複製/)
  } finally { t.m.unmount() }
})

test('#3155 群組：最近幾則換成一句與「？」，隱私那句點了才出現', async () => {
  const t = mountSheet()
  try {
    await t.flow.openInvite({ type: 'room', roomId: 'g1' }); await t.m.nextTick()
    assert.equal(bodyText(t.m), squash(NOTE_ROW + CARDS_ROW + '對方只看得到加入後的訊息。？' + CONSENT_ROW))
    assert.equal(await helpOf(t.m, '說明'), HELP)
  } finally { t.m.unmount() }
})

test('#3155 邀請頁「？」點開那行靠左（蓋過共用樣式的靠右）、排在這一行的最下面', () => {
  const css = fs.readFileSync(new URL('../../ui/themes/base/group.css', import.meta.url), 'utf8')
  assert.match(css, /\.gs-seedrow \.asn-help \+ \.asn-note\{order:1;justify-content:flex-start\}/)
})
