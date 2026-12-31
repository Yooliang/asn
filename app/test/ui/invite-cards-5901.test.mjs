import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { INVITE_CARDS_LABEL, INVITE_CARDS_REFUSED, INVITE_CARDS_UNREAD, createGroupApi, inviteBody, inviteCardsText } from '../../ui/lib/rooms/groups.mjs'
import { mountComponent } from '../helpers/render.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const CODE = 'AbCdEf0123456789_-xyz'
const LINK = { id: 'inv1', code: CODE, link: `https://myasn.app/i/${CODE}` }
const ROOM = { type: 'room', roomId: 'g1' }
const FRIEND = { id: 'H/財務', node: 'H', agent: '財務', nick: '財務', status: 'online' }

function mountSheet({ defaults = () => ({ rows: [], defaults: { ask: 4, exec: 0 } }), create = () => LINK } = {}) {
  let flow
  const calls = []
  const invoke = async (cmd, args) => {
    calls.push(args)
    if (args.action === 'group_card_empty_list') return defaults()
    if (args.action === 'group_invite_create') return create(args.body)
    return {}
  }
  const m = mountComponent(GroupSheet, Vue => {
    flow = createGroupFlow({
      api: createGroupApi(invoke), copy: async () => {}, openRoom() {}, refreshRooms: async () => {},
      getFriends: () => [FRIEND], getRoom: () => undefined, logOf: () => [], reactive: Vue.reactive,
    })
    return { flow }
  })
  const find = sel => m.find(sel, m.document.body)
  const text = sel => (find(sel)?.textContent ?? '').replace(/\s+/g, '')
  const type = async (sel, v) => { const el = find(sel); el.value = v; el.dispatchEvent(new m.window.Event('input')); await m.nextTick() }
  const settle = async () => { await m.nextTick(); await m.nextTick() }
  const created = () => calls.filter(c => c.action === 'group_invite_create').map(c => c.body)
  const okBtn = () => [...m.document.body.querySelectorAll('button')].find(b => b.textContent.includes('產生邀請連結'))
  const openCards = async () => { [...m.document.body.querySelectorAll('.gs-line button')].find(b => b.textContent.trim() === '設定').click(); await settle() }
  return { m, flow, calls, find, text, type, settle, created, okBtn, openCards }
}

test('#5901 邀請頁：張數欄預填後台回的主人預設，照填的送出，完成頁寫出送了幾張', async () => {
  const t = mountSheet()
  try {
    await t.flow.openInvite(ROOM); t.flow.state.consent = true; await t.settle()
    assert.deepEqual(t.calls[0], { action: 'group_card_empty_list', body: {} }, '預設張數經後台既有的讀法（myCardDefaults）拿')
    assert.equal(t.text('.gs-line-now'), '詢問4張、執行0張', '收著的那一行寫出目前的張數')
    await t.openCards()
    assert.equal(t.find('.gs-cards').getAttribute('aria-label'), INVITE_CARDS_LABEL)
    assert.equal(t.find('.gs-askcards').value, '4')
    assert.equal(t.find('.gs-execcards').value, '0')
    await t.type('.gs-execcards', '2')
    assert.equal(t.text('.gs-line-now'), '詢問4張、執行2張', '改了張數，那一行跟著改')
    await t.flow.confirmInvite(); await t.settle()
    assert.deepEqual(t.created(), [{ kind: 'room', room: 'g1', ask_cards: 4, exec_cards: 2, consent: true }])
    assert.equal(t.text('.gs-sentcards'), '卡片：詢問4張、執行2張')
  } finally { t.m.unmount() }
})

test('#5901 一對一邀請也帶張數；預設還沒回來前已經打的字不被蓋掉', async () => {
  let release
  const t = mountSheet({ defaults: () => new Promise(r => { release = () => r({ defaults: { ask: 10, exec: 3 } }) }) })
  try {
    const loading = t.flow.openInvite({ type: 'friend', friend: FRIEND }); t.flow.state.consent = true; await t.settle()
    await t.openCards(); await t.type('.gs-askcards', '1')
    release(); await loading; await t.settle()
    assert.equal(t.find('.gs-askcards').value, '1')
    assert.equal(t.find('.gs-execcards').value, '3')
    await t.flow.confirmInvite(); await t.settle()
    assert.deepEqual(t.created(), [{ kind: 'conversation', node: 'H', agent: '財務', seed: 40, ask_cards: 1, exec_cards: 3, consent: true }])
  } finally { t.m.unmount() }
})

test('#5901 讀不到預設：欄位空著、說明照你的預設，送出不帶張數交給後台補，完成頁寫照你的預設', async () => {
  const info = console.info; console.info = () => {}
  const t = mountSheet({ defaults: () => { throw new Error('HTTP 503') } })
  try {
    await t.flow.openInvite(ROOM); t.flow.state.consent = true; await t.settle()
    assert.equal(t.text('.gs-line-now'), '詢問照你的預設、執行照你的預設', '讀不到就照今天的說法，不編數字')
    await t.openCards()
    assert.equal(t.find('.gs-askcards').value, '')
    assert.equal(t.find('.gs-askcards').getAttribute('placeholder'), '照你的預設')
    assert.match(t.text('.gs-body'), new RegExp(INVITE_CARDS_UNREAD.replace(/[()>]/g, '.').replace(/\s+/g, '')))
    await t.flow.confirmInvite(); await t.settle()
    assert.deepEqual(t.created(), [{ kind: 'room', room: 'g1', consent: true }])
    assert.equal(t.text('.gs-sentcards'), '卡片：詢問照你的預設、執行照你的預設')
  } finally { console.info = info; t.m.unmount() }
})

test('#5901 負數、小數擋在送出前；後台退回超過上限時說張數的事，不是一般的格式不對', async () => {
  const t = mountSheet({ create: () => { throw new Error('bad_request') } })
  try {
    await t.flow.openInvite(ROOM); t.flow.state.consent = true; await t.settle(); await t.openCards()
    for (const bad of ['-1', '1.5']) {
      await t.type('.gs-askcards', bad); await t.settle()
      assert.match(t.text('.asn-why'), /詢問卡張數要填0以上的整數/, bad)
      assert.equal(t.okBtn().disabled, true, bad)
      await t.openCards()
      assert.match(t.text('.asn-why'), /詢問卡張數要填0以上的整數/, '收起來也看得到原因')
      await t.openCards()
      await t.flow.confirmInvite(); await t.settle()
      assert.deepEqual(t.created(), [], bad)
    }
    await t.type('.gs-askcards', '500'); await t.settle()
    assert.equal(t.okBtn().disabled, false, '上限只寫在後台，前端不另存一份')
    await t.flow.confirmInvite(); await t.settle()
    assert.deepEqual(t.created(), [{ kind: 'room', room: 'g1', ask_cards: 500, exec_cards: 0, consent: true }])
    assert.equal(t.flow.state.error, INVITE_CARDS_REFUSED)
    assert.equal(t.flow.state.step, 'confirm')
  } finally { t.m.unmount() }
})

test('#5901 關掉再開別的邀請：上一次晚到的預設不套到這一次', async () => {
  const late = []
  const t = mountSheet({ defaults: () => new Promise(r => late.push(r)) })
  try {
    const first = t.flow.openInvite(ROOM); await t.settle()
    t.flow.close()
    const second = t.flow.openInvite({ type: 'friend', friend: FRIEND }); await t.settle()
    late[0]({ defaults: { ask: 7, exec: 7 } }); await first; await t.settle(); await t.openCards()
    assert.equal(t.find('.gs-askcards').value, '')
    late[1]({ defaults: { ask: 2, exec: 1 } }); await second; await t.settle()
    assert.deepEqual([t.find('.gs-askcards').value, t.find('.gs-execcards').value], ['2', '1'])
  } finally { t.m.unmount() }
})

test('#5901 張數的預設與上限前端不另寫一份：只寫在後台 card_quota.ts', () => {
  const src = ['groups.mjs', 'group-flow.mjs', 'group-sheet.mjs'].map(f => fs.readFileSync(new URL(`../../ui/lib/rooms/${f}`, import.meta.url), 'utf8')).join('\n')
  assert.doesNotMatch(src, /CARDS_MAX|CARDS_DEFAULT|card_quota/)
  assert.doesNotMatch(src, /:max="[^"]*CARD|max="\d+"[^>]*cards/i)
  assert.deepEqual(inviteBody(ROOM, 0, '', { ask: ' 3 ', exec: '' }), { kind: 'room', room: 'g1', ask_cards: 3 })
  assert.equal(inviteCardsText({ ask: 10, exec: 3 }), '卡片：詢問 10 張、執行 3 張')
})
