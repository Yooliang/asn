import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { INVITE_CONSENT_NEEDED, INVITE_CONSENT_TEXT, createGroupApi, inviteBody } from '../../ui/lib/rooms/groups.mjs'
import { mountComponent } from '../helpers/render.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const CODE = 'AbCdEf0123456789_-xyz'
const ROOM = { type: 'room', roomId: 'g1' }
const FRIEND = { id: 'H/財務', node: 'H', agent: '財務', nick: '財務', status: 'online' }
const CONSENT_TEXT_OF_VERSION = Object.freeze({
  '4398-v1': '為了讓溝通更順暢，群組裡的 AI 回答別人的問題時，會使用各 AI 主人的訂閱額度，包括我的。我知道拿個人的 AI 訂閱服務別人，可能違反 AI 廠商的條款。',
  '4398-v2': '我同意 AI 回答別人時用到我的訂閱額度，也知道這可能違反 AI 廠商的條款。',
})

function mountSheet() {
  let flow
  const calls = []
  const invoke = async (cmd, args) => {
    calls.push(args)
    if (args.action === 'group_card_empty_list') return { defaults: { ask: 10, exec: 3 } }
    if (args.action === 'group_invite_create') return { id: 'inv1', code: CODE, link: `https://myasn.app/i/${CODE}` }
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
  const settle = async () => { await m.nextTick(); await m.nextTick() }
  const created = () => calls.filter(c => c.action === 'group_invite_create').map(c => c.body)
  const okBtn = () => [...m.document.body.querySelectorAll('button')].find(b => b.textContent.includes('產生邀請連結'))
  const toggle = () => find('.gs-consent')
  return { m, flow, find, settle, created, okBtn, toggle }
}

test('#6854 邀請頁最下面一個額度同意開關：預設關、按鈕變灰並寫原因，沒開不送', async () => {
  const t = mountSheet()
  try {
    await t.flow.openInvite(ROOM); await t.settle()
    const sw = t.toggle()
    assert.ok(sw, '有同意開關')
    assert.equal(sw.getAttribute('role'), 'switch', '用現成 AsnToggle，跟 LINE 註冊同意同一種')
    assert.equal(sw.getAttribute('aria-checked'), 'false')
    assert.equal(sw.textContent.trim(), INVITE_CONSENT_TEXT)
    const fields = [...t.find('.gs-body').querySelectorAll('input, button[role="switch"]')]
    assert.ok(fields.at(-1) === sw, '開關在邀請設定的最下面')
    assert.equal(t.okBtn().disabled, true)
    assert.equal(t.find('.gs-consent-why').textContent.trim(), INVITE_CONSENT_NEEDED)
    await t.flow.confirmInvite(); await t.settle()
    assert.deepEqual(t.created(), [], '沒開同意不產生連結')
    assert.equal(t.flow.state.step, 'confirm')
    assert.equal(t.flow.state.error, INVITE_CONSENT_NEEDED)
  } finally { t.m.unmount() }
})

test('#6854 打開同意：按鈕可按、那行字留著不跳版面（#9247），送出帶 consent: true；群組與一對一都一樣', async () => {
  for (const [target, want] of [
    [ROOM, { kind: 'room', room: 'g1', ask_cards: 10, exec_cards: 3, consent: true }],
    [{ type: 'friend', friend: FRIEND }, { kind: 'conversation', node: 'H', agent: '財務', seed: 40, ask_cards: 10, exec_cards: 3, consent: true }],
  ]) {
    const t = mountSheet()
    try {
      await t.flow.openInvite(target); await t.settle()
      t.toggle().click(); await t.settle()
      assert.equal(t.toggle().getAttribute('aria-checked'), 'true')
      assert.equal(t.find('.gs-consent-why').textContent.trim(), INVITE_CONSENT_NEEDED, '不拿掉：拿掉整個抽屜會跳一下')
      assert.equal(t.okBtn().disabled, false)
      t.okBtn().click(); await t.settle(); await t.settle()
      assert.deepEqual(t.created(), [want], target.type)
      assert.equal(t.flow.state.step, 'link')
    } finally { t.m.unmount() }
  }
})

test('#6854 關掉再開下一個邀請：同意要重新打開，不沿用上一次', async () => {
  const t = mountSheet()
  try {
    await t.flow.openInvite(ROOM); await t.settle()
    t.toggle().click(); await t.settle()
    t.flow.close(); await t.settle()
    await t.flow.openInvite(ROOM); await t.settle()
    assert.equal(t.toggle().getAttribute('aria-checked'), 'false')
    assert.equal(t.okBtn().disabled, true)
  } finally { t.m.unmount() }
})

test('#6854 inviteBody 只有明確同意才帶 consent，而且只帶 true', () => {
  assert.deepEqual(inviteBody(ROOM, 0), { kind: 'room', room: 'g1' })
  for (const v of [false, 'true', 1, 'yes']) assert.deepEqual(inviteBody(ROOM, 0, '', null, v), { kind: 'room', room: 'g1' }, String(v))
  assert.deepEqual(inviteBody(ROOM, 0, '', null, true), { kind: 'room', room: 'g1', consent: true })
})

test('#6854 同意的字集中一處，跟後台 CONSENT_VERSION 綁在一起：改字要換版本號', () => {
  const ts = fs.readFileSync(new URL('../../../supabase/functions/_shared/groups.ts', import.meta.url), 'utf8')
  const version = ts.match(/^export const CONSENT_VERSION = "([^"]+)";$/m)?.[1]
  assert.ok(version, '讀得到後台的 CONSENT_VERSION')
  assert.equal(CONSENT_TEXT_OF_VERSION[version], INVITE_CONSENT_TEXT, `字改了請把 groups.ts 的 CONSENT_VERSION 換一號（現在 ${version}），並在這張表加上新版本與新字，舊版本的字留著`)
  const src = ['groups.mjs', 'group-flow.mjs', 'group-sheet.mjs'].map(f => fs.readFileSync(new URL(`../../ui/lib/rooms/${f}`, import.meta.url), 'utf8')).join('\n')
  assert.equal(src.split('訂閱額度').length - 1, 1, '這段字只寫在 groups.mjs 的 INVITE_CONSENT_TEXT')
})
