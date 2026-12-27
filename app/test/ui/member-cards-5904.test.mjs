import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { createGroupApi, groupErrorText, INVITE_CARDS_REFUSED } from '../../ui/lib/rooms/groups.mjs'
import { CARD_GRANT_NOTE, CARDS_FOR_YOUR_AI, CARDS_LOAD_FAILED, grantProblem, memberCards, withAiLabels } from '../../ui/lib/rooms/member-cards.mjs'
import { FORBIDDEN_CODE, FORBIDDEN_TEXT, createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { mountComponent } from '../helpers/render.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')
const KEY = 'x:22222222-2222-2222-2222-222222222222'
const OTHER = 'x:33333333-3333-3333-3333-333333333333'
const PID = 'p_0123456789abcdef0123', PID2 = 'p_abcdefabcdefabcdef01'
const ROOM = {
  name: '財務小組', is_host: true,
  members: [
    { key: '~u:11111111-1111-1111-1111-111111111111', display_label: '侑良', member_kind: 'human', mine: true, role: 'owner' },
    { key: KEY, display_label: '王小姐', member_kind: 'human' },
    { key: OTHER, display_label: '林經理', member_kind: 'human' },
    { key: 'H~財務', display_label: '財務', member_kind: 'ai', kind: 'window', mine: true },
  ],
}
const NOTES = { notes: [{ key: KEY, name: '王小姐', perm: null, ai_note: '這位是會計師', invited_by_me: true, cards: [
  { ai: 'H~財務', name: '財務', partner_id: PID, ask: 2, exec: 0 },
  { ai: 'H~報表', name: '報表', partner_id: PID2, ask: 10, exec: 3 },
] }] }

function mountSheet({ notes = () => NOTES, grant = () => ({ remaining: 7 }), rooms = { g1: ROOM }, invoke = null } = {}) {
  let flow
  const calls = []
  const fake = async (cmd, args) => {
    calls.push(args)
    if (args.action === 'group_note_list') return notes(args.body)
    if (args.action === 'group_card_grant') return grant(args.body)
    return {}
  }
  const m = mountComponent(GroupSheet, Vue => {
    flow = createGroupFlow({
      api: createGroupApi(invoke ?? fake), copy: async () => {}, openRoom() {}, refreshRooms: async () => {},
      getFriends: () => [], getRoom: id => rooms[id], logOf: () => [], reactive: Vue.reactive,
    })
    return { flow }
  })
  const find = sel => m.find(sel, m.document.body)
  const findAll = sel => m.findAll(sel, m.document.body)
  const text = el => (el?.textContent ?? '').replace(/\s+/g, '')
  const settle = async () => { for (let i = 0; i < 4; i++) await m.nextTick() }
  const click = async el => { el.click(); await settle() }
  const set = async (sel, v) => { const el = find(sel); el.value = v; el.dispatchEvent(new m.window.Event('input')); await settle() }
  return { m, flow, calls, find, findAll, text, settle, click, set }
}

const sentGrant = s => {
  const { client_id: id, ...body } = s.calls.find(c => c.action === 'group_card_grant')?.body ?? {}
  assert.match(String(id), /^[0-9a-f-]{36}$/)
  return body
}

test('#5904 前端不另存卡片上限：上限只在後台 card_quota.ts，畫面不照抄', () => {
  for (const rel of ['../../ui/lib/rooms/member-cards.mjs', '../../ui/lib/rooms/group-sheet.mjs', '../../ui/lib/rooms/group-flow.mjs']) assert.ok(!/\b(?:CARD_MAX|CARDS_MAX)\b|\b99\b/.test(read(rel)), rel + ' 不准另存卡片上限')
})

test('#5904 讀回的身分備註照成員清單那把鍵整理成每個 AI 一列；鍵或夥伴編號不對的不收', () => {
  assert.deepEqual(memberCards(NOTES.notes), { [KEY]: [{ partnerId: PID, ai: 'H~財務', name: '財務', ask: 2, exec: 0 }, { partnerId: PID2, ai: 'H~報表', name: '報表', ask: 10, exec: 3 }] })
  assert.deepEqual(memberCards([{ member: '~u:22222222-2222-2222-2222-222222222222', cards: NOTES.notes[0].cards }]), {}, '舊版回的原始鍵對不上成員清單，不顯示')
  assert.deepEqual(memberCards([{ key: KEY, cards: [{ partner_id: 'p_123', ask: 1, exec: 1 }] }]), {})
  assert.deepEqual(memberCards([{ key: KEY, cards: [] }]), {}, '你沒帶 AI 進群就沒有可補的')
  assert.deepEqual(memberCards([{ key: KEY, cards: [{ partner_id: PID, name: '', ask: -1, exec: '3' }] }]), { [KEY]: [{ partnerId: PID, ai: '', name: 'AI', ask: null, exec: null }] })
  assert.deepEqual(memberCards(undefined), {})
})

test('#5904 補卡張數：加上至少 1 張；直接改成可以是 0；超過上限交給後台回 cards_over_max', () => {
  const g = o => ({ kind: 'ask', mode: 'add', ask: 97, exec: 0, count: '1', ...o })
  assert.equal(grantProblem(g({})), '')
  assert.equal(grantProblem(g({ count: '' })), '請填張數。')
  assert.equal(grantProblem(g({ count: '1.5' })), '張數要填整數。')
  assert.equal(grantProblem(g({ count: -2 })), '張數不能是負的。')
  assert.match(grantProblem(g({ count: '0' })), /至少補 1 張/)
  assert.equal(grantProblem(g({ count: '3' })), '')
  assert.equal(grantProblem(g({ count: '1000' })), '')
  assert.equal(grantProblem(g({ kind: 'exec', count: '3' })), '')
  assert.equal(grantProblem(g({ mode: 'set', count: 0 })), '')
  assert.equal(grantProblem(g({ mode: 'set', count: '1000' })), '')
  assert.equal(grantProblem(null), '')
})

test('#5904 成員與設定：後台回了張數的人那一列下面列出對你每個 AI 剩幾張，各有補卡；後台沒回的人沒有', async () => {
  const s = mountSheet()
  try {
    s.flow.openManage('g1')
    await s.settle()
    assert.deepEqual(s.calls.filter(c => c.action === 'group_note_list').map(c => c.body), [{ room: 'g1' }])
    const rows = s.findAll('.gs-members li.gs-cardrow')
    assert.deepEqual(rows.map(s.text), [CARDS_FOR_YOUR_AI.replace(/\s+/g, ''), '財務：詢問2張、執行0張補卡', '報表：詢問10張、執行3張補卡'])
    const items = s.findAll('.gs-members li').map(s.text)
    assert.equal(items.indexOf(CARDS_FOR_YOUR_AI.replace(/\s+/g, '')), items.findIndex(t => t.startsWith('王')) + 1, '卡片列接在王小姐那一列下面')
    assert.ok(items.findIndex(t => t.startsWith('林')) > items.indexOf('報表：詢問10張、執行3張補卡'), '後台沒回林經理，沒有卡片列')
    assert.ok(s.findAll('.asn-note').some(n => s.text(n) === CARD_GRANT_NOTE.replace(/\s+/g, '')))
  } finally { s.m.unmount() }
})

test('#5904 別人邀進群的人（#6060 後台多回 invited_by_me: false、身分備註是空的）一樣列出張數、能補卡', async () => {
  const notes = () => ({ notes: [...NOTES.notes, { key: OTHER, name: '林經理', perm: null, ai_note: '', invited_by_me: false, cards: [{ ai: 'H~財務', name: '財務', partner_id: PID, ask: 0, exec: 1 }] }] })
  const s = mountSheet({ notes })
  try {
    s.flow.openManage('g1')
    await s.settle()
    const items = s.findAll('.gs-members li').map(s.text)
    const lin = items.findIndex(t => t.startsWith('林'))
    assert.deepEqual(items.slice(lin + 1, lin + 3), [CARDS_FOR_YOUR_AI.replace(/\s+/g, ''), '財務：詢問0張、執行1張補卡'], '林經理那一列下面也有卡片列')
    await s.click(s.findAll('.gs-cardrow button')[2])
    assert.equal(s.text(s.find('.gs-fs legend')), '幫林經理補財務的卡')
    await s.set('.gs-fs .gs-num', '5')
    await s.click(s.findAll('.gs-fs button').at(-1))
    assert.deepEqual(sentGrant(s), { room: 'g1', member: OTHER, ai: PID, kind: 'ask', count: 5, set: false })
  } finally { s.m.unmount() }
})

test('#5904 補卡：用成員清單那把鍵與夥伴編號送出，成功後說現在有幾張並重讀', async () => {
  const s = mountSheet()
  try {
    s.flow.openManage('g1')
    await s.settle()
    await s.click(s.findAll('.gs-cardrow button')[1])
    assert.equal(s.text(s.find('.gs-fs legend')), '幫王小姐補報表的卡')
    await s.click(s.findAll('.gs-fs input[type=radio]')[1])
    await s.set('.gs-fs .gs-num', '2')
    const submit = s.findAll('.gs-fs button').at(-1)
    assert.equal(submit.disabled, false)
    await s.click(submit)
    assert.deepEqual(sentGrant(s), { room: 'g1', member: KEY, ai: PID2, kind: 'exec', count: 2, set: false })
    assert.ok(!s.find('.gs-fs'), '送出後補卡框收起來')
    assert.ok(s.findAll('.asn-note').some(n => s.text(n) === '王小姐對報表的執行卡現在有7張。'))
    assert.equal(s.calls.filter(c => c.action === 'group_note_list').length, 2, '補完重讀張數')
  } finally { s.m.unmount() }
})

test('#5904 補卡：改成 0 張也能送；張數不對時按鈕變灰並說原因', async () => {
  const s = mountSheet()
  try {
    s.flow.openManage('g1')
    await s.settle()
    await s.click(s.findAll('.gs-cardrow button')[0])
    const submit = () => s.findAll('.gs-fs button').at(-1)
    assert.equal(submit().disabled, true)
    assert.equal(s.text(s.find('.gs-fs .asn-why')), '請填張數。')
    await s.set('.gs-fs .gs-num', '0')
    assert.equal(submit().disabled, true)
    await s.click(s.findAll('.gs-fs input[type=radio]')[3])
    assert.equal(submit().disabled, false)
    assert.ok(!s.find('.gs-fs .asn-why'))
    await s.click(submit())
    assert.deepEqual(sentGrant(s), { room: 'g1', member: KEY, ai: PID, kind: 'ask', count: 0, set: true })
  } finally { s.m.unmount() }
})

test('#5904 補卡失敗：對話框底部講白話，輸入的留著可以再送', async () => {
  const s = mountSheet({ grant: () => { throw new Error('HTTP 409 cards_over_max') } })
  try {
    s.flow.openManage('g1')
    await s.settle()
    await s.click(s.findAll('.gs-cardrow button')[0])
    await s.set('.gs-fs .gs-num', '5')
    await s.click(s.findAll('.gs-fs button').at(-1))
    assert.equal(s.text(s.find('.gs-status')), groupErrorText('cards_over_max').replace(/\s+/g, ''))
    assert.equal(s.find('.gs-fs .gs-num').value, '5')
  } finally { s.m.unmount() }
})

test('#5904 補卡填太大，後台回 bad_request、電腦端回張數不對：說張數要改小，不叫人更新 ASN；填的留著', async () => {
  for (const [mode, why] of [[0, 'HTTP 400 bad_request'], [1, 'HTTP 400 bad_request'], [0, '張數不對']]) {
    const s = mountSheet({ grant: () => { throw new Error(why) } })
    try {
      s.flow.openManage('g1')
      await s.settle()
      await s.click(s.findAll('.gs-cardrow button')[0])
      await s.click(s.findAll('.gs-fs input[type=radio]')[2 + mode])
      await s.set('.gs-fs .gs-num', '120')
      await s.click(s.findAll('.gs-fs button').at(-1))
      assert.equal(s.calls.filter(c => c.action === 'group_card_grant').length, 1)
      assert.equal(s.text(s.find('.gs-status')), INVITE_CARDS_REFUSED.replace(/\s+/g, ''))
      assert.equal(s.find('.gs-fs .gs-num').value, '120')
    } finally { s.m.unmount() }
  }
})

test('#5904 張數不對時在輸入框按 Enter 也不送', async () => {
  const s = mountSheet()
  try {
    s.flow.openManage('g1')
    await s.settle()
    await s.click(s.findAll('.gs-cardrow button')[0])
    const enter = async () => { s.find('.gs-fs .gs-num').dispatchEvent(new s.m.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await s.settle() }
    const sent = () => s.calls.filter(c => c.action === 'group_card_grant').length
    for (const v of ['', '0', '-1', '1.5']) { await s.set('.gs-fs .gs-num', v); await enter(); assert.equal(sent(), 0, v) }
    await s.set('.gs-fs .gs-num', '3')
    await enter()
    assert.equal(sent(), 1)
  } finally { s.m.unmount() }
})

test('#5904 成員與設定開著時成員有增減：重讀張數', async () => {
  const rooms = { g1: ROOM }
  const s = mountSheet({ rooms })
  try {
    s.flow.openManage('g1')
    await s.settle()
    const reads = () => s.calls.filter(c => c.action === 'group_note_list').length
    assert.equal(reads(), 1)
    rooms.g1 = { ...ROOM, members: ROOM.members.filter(m => m.key !== OTHER) }
    await s.flow.addAi('H~財務')
    await s.settle()
    assert.equal(reads(), 2)
  } finally { s.m.unmount() }
})

test('#5904 讀不到張數：說讀不到，原因寫進記錄，不靜默', async () => {
  const logs = []
  const info = console.info
  console.info = (...a) => logs.push(a.join(' '))
  const s = mountSheet({ notes: () => { throw new Error('HTTP 500 internal') } })
  try {
    s.flow.openManage('g1')
    await s.settle()
    assert.equal(s.findAll('.gs-cardrow').length, 0)
    assert.ok(s.findAll('.asn-note').some(n => s.text(n) === CARDS_LOAD_FAILED.replace(/\s+/g, '')))
    assert.ok(logs.some(l => l.includes('讀成員卡片張數失敗') && l.includes('HTTP 500 internal')))
  } finally { console.info = info; s.m.unmount() }
})

test('#5904 卡片列的 AI 名字跟成員清單同一份（同名的照清單加編號）', () => {
  const cards = memberCards(NOTES.notes)
  const named = withAiLabels(cards, [{ ref: 'H~財務', label: '財務（2）', kind: 'ai' }, { ref: KEY, label: '王小姐', kind: 'human' }])
  assert.deepEqual(named[KEY].map(c => c.name), ['財務（2）', '報表'])
})

test('#5904 同一群組再開一次成員與設定，卡片列照樣出來', async () => {
  const s = mountSheet()
  try {
    s.flow.openManage('g1')
    await s.settle()
    s.flow.openManage('g1')
    await s.settle()
    assert.equal(s.findAll('.gs-cardrow').length, 3)
  } finally { s.m.unmount() }
})

test('#5904 讀張數的回應晚到：已換群組或關掉就不寫進畫面', async () => {
  const gate = []
  const ROOM2 = { ...ROOM, name: '另一組', members: ROOM.members.slice(0, 1) }
  const s = mountSheet({ rooms: { g1: ROOM, g2: ROOM2 }, notes: b => new Promise(r => gate.push({ room: b.room, done: r })) })
  try {
    s.flow.openManage('g1')
    s.flow.openManage('g2')
    await s.settle()
    gate.find(x => x.room === 'g2').done({ notes: [] })
    gate.find(x => x.room === 'g1').done(NOTES)
    await s.settle()
    assert.deepEqual(s.flow.state.cards, {}, 'g1 晚到的不能蓋掉 g2')
    s.flow.close()
    s.flow.openManage('g1')
    s.flow.close()
    gate.at(-1).done(NOTES)
    await s.settle()
    assert.deepEqual(s.flow.state.cards, {}, '關掉後晚到的不寫')
  } finally { s.m.unmount() }
})

test('#5904 補卡送出中換了群組：結果不寫進別的群組', async () => {
  let finish
  const ROOM2 = { ...ROOM, name: '另一組', members: ROOM.members.slice(0, 1) }
  const s = mountSheet({ rooms: { g1: ROOM, g2: ROOM2 }, grant: () => new Promise(r => { finish = r }) })
  try {
    s.flow.openManage('g1')
    await s.settle()
    await s.click(s.findAll('.gs-cardrow button')[0])
    await s.set('.gs-fs .gs-num', '2')
    s.findAll('.gs-fs button').at(-1).click()
    await s.settle()
    s.flow.openManage('g2')
    await s.settle()
    finish({ remaining: 4 })
    await s.settle()
    assert.equal(s.flow.state.roomId, 'g2')
    assert.equal(s.flow.state.note, '')
  } finally { s.m.unmount() }
})

test('#6768 網頁版讀得到張數、也能補卡：走網頁主機送到後台，不再說網頁版看不到', async () => {
  const sent = []
  const fetchFn = async (url, init = {}) => {
    const action = new URL(url).searchParams.get('action')
    sent.push([action, JSON.parse(init.body ?? 'null')])
    const json = action === 'group_note_list' ? NOTES : action === 'group_card_grant' ? { remaining: 7 } : {}
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => json, text: async () => JSON.stringify(json) }
  }
  const memory = new Map()
  const storage = { getItem: k => memory.get(k) ?? null, setItem: (k, v) => { memory.set(k, String(v)) }, removeItem: k => { memory.delete(k) } }
  const session = createWebSession({ storage })
  session.setToken('header.payload.signature')
  const base = 'https://relay.example.test'
  const host = createWebHost({ storage, base, fetchFn, backend: createBackend({ base, session, fetchFn, log() {} }) })
  const s = mountSheet({ invoke: (cmd, args) => host.invoke(cmd, args) })
  const settle = async () => { for (let i = 0; i < 10; i++) { await new Promise(r => setTimeout(r, 0)); await s.settle() } }
  try {
    s.flow.openManage('g1')
    await settle()
    assert.deepEqual(s.findAll('.gs-members li.gs-cardrow').map(s.text), [CARDS_FOR_YOUR_AI.replace(/\s+/g, ''), '財務：詢問2張、執行0張補卡', '報表：詢問10張、執行3張補卡'])
    assert.doesNotMatch(s.findAll('.asn-note').map(s.text).join(''), /網頁版/)
    await s.click(s.findAll('.gs-cardrow button')[0])
    await s.set('.gs-fs .gs-num', '5')
    await s.click(s.findAll('.gs-fs button').at(-1))
    await settle()
    const { client_id: id, ...body } = sent.find(([a]) => a === 'group_card_grant')?.[1] ?? {}
    assert.deepEqual(body, { room: 'g1', member: KEY, ai: PID, kind: 'ask', count: 5, set: false })
    assert.match(id, /^[0-9a-f-]{36}$/, '網頁版補卡也帶單號，重送不會補兩次')
    assert.ok(s.findAll('.asn-note').some(n => s.text(n) === '王小姐對財務的詢問卡現在有7張。'))
  } finally { s.m.unmount() }
})

test('#6768 讀不到張數一律說晚點再打開：後台回沒有權限也一樣，不叫人換到電腦或手機', async () => {
  const s = mountSheet({ notes: () => { throw Object.assign(new Error(FORBIDDEN_TEXT), { code: FORBIDDEN_CODE }) } })
  const info = console.info
  console.info = () => {}
  try {
    s.flow.openManage('g1')
    await s.settle()
    assert.equal(s.findAll('.gs-cardrow').length, 0)
    assert.ok(s.findAll('.asn-note').some(n => s.text(n) === CARDS_LOAD_FAILED.replace(/\s+/g, '')))
  } finally { console.info = info; s.m.unmount() }
})
