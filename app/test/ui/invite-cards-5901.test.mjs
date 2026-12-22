import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { ASK_CARDS_DEFAULT, CARDS_MAX, EXEC_CARDS_DEFAULT, INVITE_CARDS_HINT, INVITE_CARDS_LABEL, createGroupApi, inviteBody, inviteCardsProblem, readCardCount } from '../../ui/lib/rooms/groups.mjs'
import { mountComponent } from '../helpers/render.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')
const QUOTA = read('../../../supabase/functions/_shared/card_quota.ts')
const BUILDERS = read('../../src-tauri/src/relay/builders.rs')
const CODE = 'AbCdEf0123456789_-xyz'
const ASN_LINK = `https://myasn.app/i/${CODE}`
const FRIEND = { id: 'H/財務', node: 'H', agent: '財務', nick: '財務', status: 'online', device: '家用機' }
const ROOM = { type: 'room', roomId: 'g1' }

function mountSheet(reply) {
  let flow
  const calls = []
  const invoke = async (cmd, args) => { calls.push(args); return args.action === 'group_invite_create' ? reply : {} }
  const m = mountComponent(GroupSheet, Vue => {
    flow = createGroupFlow({
      api: createGroupApi(invoke), copy: async () => {}, openRoom() {}, refreshRooms: async () => {},
      getFriends: () => [FRIEND], getRoom: () => undefined, logOf: () => [], reactive: Vue.reactive,
    })
    return { flow }
  })
  const find = sel => m.find(sel, m.document.body)
  const findAll = sel => m.findAll(sel, m.document.body)
  const text = sel => (find(sel)?.textContent ?? '').replace(/\s+/g, '')
  const nums = () => findAll('.gs-fs .gs-num')
  const typeAt = async (i, v) => {
    const el = nums()[i]
    el.value = v; el.dispatchEvent(new m.window.Event('input')); await m.nextTick()
  }
  const confirmBtn = () => findAll('.gs-foot button').at(-1)
  const settle = async () => { await m.nextTick(); await m.nextTick() }
  return { m, flow, calls, find, findAll, text, nums, typeAt, confirmBtn, settle }
}

test('#5901 預設張數與上限跟後台 card_quota.ts 同一份', () => {
  assert.equal(Number(/export const ASK_CARDS_DEFAULT = (\d+);/.exec(QUOTA)?.[1]), ASK_CARDS_DEFAULT)
  assert.equal(Number(/export const EXEC_CARDS_DEFAULT = (\d+);/.exec(QUOTA)?.[1]), EXEC_CARDS_DEFAULT)
  assert.equal(Number(/export const CARDS_MAX = (\d+);/.exec(QUOTA)?.[1]), CARDS_MAX)
})

test('#5901 邀請送出的每一欄，電腦版與手機經過的 Rust 轉送都放行', () => {
  const at = BUILDERS.indexOf('"group_invite_create" => {')
  const arm = BUILDERS.slice(at, BUILDERS.indexOf('"group_invite_revoke"', at))
  const bodies = [
    inviteBody(ROOM, 0, '案主', { ask: 1, exec: 2 }),
    inviteBody({ type: 'friend', friend: FRIEND }, 5, '案主', { ask: 1, exec: 2 }),
  ]
  for (const key of new Set(bodies.flatMap(Object.keys))) {
    assert.ok(arm.includes(`"${key}"`) || BUILDERS.includes(`o.get("${key}")`), `Rust 的 group_invite_create 要放行 ${key}`)
  }
})

test('#5901 張數檢查：空白、負數、小數、超過上限都說哪裡不對；0 與上限可以', () => {
  assert.equal(inviteCardsProblem(0, 0), '')
  assert.equal(inviteCardsProblem(CARDS_MAX, '3'), '')
  assert.equal(inviteCardsProblem('', 3), '請填詢問卡張數。')
  assert.equal(inviteCardsProblem(10, -1), '執行卡張數不能是負的。')
  assert.equal(inviteCardsProblem('1.5', 3), '詢問卡張數要填整數。')
  assert.equal(inviteCardsProblem(10, CARDS_MAX + 1), `執行卡最多 ${CARDS_MAX} 張。`)
  assert.equal(inviteCardsProblem(1e21, 3), `詢問卡最多 ${CARDS_MAX} 張。`)
  assert.equal(inviteCardsProblem(3, -2), '執行卡張數不能是負的。')
  assert.deepEqual([readCardCount(' 7 ', '詢問卡'), readCardCount(0, '詢問卡'), readCardCount('', '詢問卡').n], [{ n: 7 }, { n: 0 }, undefined])
})

test('#5901 邀請頁：兩欄預填預設張數，改成 0 與 5 後建立，後台收到這兩個數，完成頁寫出送出的張數', async () => {
  const t = mountSheet({ id: 'inv1', code: CODE, link: ASN_LINK })
  try {
    t.flow.openInvite(ROOM); await t.m.nextTick()
    assert.equal(t.text('.gs-fs legend'), INVITE_CARDS_LABEL)
    assert.deepEqual(t.nums().map(n => n.value), [String(ASK_CARDS_DEFAULT), String(EXEC_CARDS_DEFAULT)])
    assert.deepEqual(t.nums().map(n => n.getAttribute('aria-label')), ['詢問卡張數', '執行卡張數'])
    assert.match(t.text('.gs-body'), new RegExp(INVITE_CARDS_HINT.replace(/\s+/g, '')))
    await t.typeAt(0, '0'); await t.typeAt(1, '5')
    await t.flow.confirmInvite(); await t.settle()
    assert.deepEqual(t.calls.at(-1), { action: 'group_invite_create', body: { kind: 'room', room: 'g1', ask_cards: 0, exec_cards: 5 } })
    t.flow.state.askCards = 9; await t.m.nextTick()
    assert.match(t.text('.gs-body'), /卡片：詢問0張、執行5張/)
  } finally { t.m.unmount() }
})

test('#5901 張數不對：建立鈕變灰並說明，不送出；改回來就能送', async () => {
  const t = mountSheet({ id: 'inv2', code: CODE, link: ASN_LINK })
  try {
    t.flow.openInvite({ type: 'friend', friend: FRIEND }); await t.m.nextTick()
    assert.equal(t.findAll('.gs-body .asn-why').length, 0)
    await t.typeAt(1, String(CARDS_MAX + 1))
    assert.equal(t.text('.gs-body .asn-why'), `執行卡最多${CARDS_MAX}張。`)
    assert.equal(t.confirmBtn().disabled, true)
    await t.flow.confirmInvite()
    assert.equal(t.calls.length, 0)
    await t.typeAt(1, '')
    assert.equal(t.text('.gs-body .asn-why'), '請填執行卡張數。')
    await t.typeAt(1, String(CARDS_MAX))
    assert.equal(t.confirmBtn().disabled, false)
    await t.flow.confirmInvite(); await t.settle()
    assert.deepEqual(t.calls.at(-1).body, { kind: 'conversation', node: 'H', agent: '財務', seed: 40, ask_cards: ASK_CARDS_DEFAULT, exec_cards: CARDS_MAX })
  } finally { t.m.unmount() }
})

test('#5901 關掉再開一次邀請：張數回到預設，不留上次改的數', async () => {
  const t = mountSheet({ id: 'inv3', code: CODE, link: ASN_LINK })
  try {
    t.flow.openInvite(ROOM); await t.m.nextTick()
    await t.typeAt(0, '7')
    t.flow.close(); t.flow.openInvite(ROOM); await t.m.nextTick()
    assert.deepEqual(t.nums().map(n => n.value), [String(ASK_CARDS_DEFAULT), String(EXEC_CARDS_DEFAULT)])
  } finally { t.m.unmount() }
})

test('#5901 經畫面打字：1e2 與很大的數說超過上限，1.5 說要整數；送出中兩欄鎖住；說明連到兩欄', async () => {
  const t = mountSheet(new Promise(() => {}))
  try {
    t.flow.openInvite(ROOM); await t.m.nextTick()
    assert.deepEqual(t.nums().map(n => n.getAttribute('aria-describedby')), ['gs-cards-hint', 'gs-cards-hint'])
    assert.equal(t.find('#gs-cards-hint')?.textContent.trim(), INVITE_CARDS_HINT)
    for (const [v, why] of [['1e2', `詢問卡最多${CARDS_MAX}張。`], ['1000000000000000000000', `詢問卡最多${CARDS_MAX}張。`], ['1.5', '詢問卡張數要填整數。']]) {
      await t.typeAt(0, v)
      assert.equal(t.text('.gs-body .asn-why'), why, v)
      assert.equal(t.confirmBtn().disabled, true, v)
    }
    await t.typeAt(0, '2')
    t.flow.confirmInvite(); await t.settle()
    assert.equal(t.flow.state.busy, true)
    assert.deepEqual(t.nums().map(n => n.disabled), [true, true])
  } finally { t.m.unmount() }
})
