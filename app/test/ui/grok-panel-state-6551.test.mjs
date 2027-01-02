import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { STATE_SOURCES } from '../../ui/lib/partner/partner-state.mjs'
import { SCREEN_STATUS } from '../../ui/lib/partner/partner-status.mjs'
import { createTermPoller, rowsOf } from '../../ui/lib/term/term-panel.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { composerView, termFriends } from '../../ui/lib/term/term-chat.mjs'

const rs = f => fs.readFileSync(fileURLToPath(new URL(`../../src-tauri/src/launch/term/${f}`, import.meta.url)), 'utf8')
const RS = rs('status.rs') + rs('prompt.rs')
const PROMPT = { kind: 'menu', text: '要信任這個資料夾嗎？', options: [{ n: 1, label: 'Yes' }] }
const rowOf = (st, profile = 'grok') => rowsOf([{ id: '1', profile, cwd: '/w/proj' }], st === undefined ? {} : { 1: st })[0]
const friendOf = (st, profile) => termFriends([rowOf(st, profile)], { selfNode: 'T' })[0]

test('#6551 Grok 讀畫面的四種結果經共用契約：狀態一致、方式是讀畫面', () => {
  assert.equal(STATE_SOURCES['grok-screen'].via, 'screen')
  for (const state of ['busy', 'idle', 'waiting_user', 'unknown']) assert.ok(RS.includes(`"${state}"`), `電腦端會回 ${state}`)
  for (const state of ['busy', 'idle', 'waiting_user', 'unknown']) {
    const r = rowOf({ state, prompt: state === 'waiting_user' ? PROMPT : null })
    assert.deepEqual([r.state, r.via], [state, 'screen'], state)
  }
  assert.equal(rowOf({ state: 'waiting_user', prompt: PROMPT }).prompt.options.length, 1, '選項照舊帶出')
})

test('#6551 查了但讀不到、或看不懂的結果是 unknown，不是閒置', () => {
  for (const st of [null, {}, { state: '' }, { state: null }, { state: 'frobnicate' }, { state: 'login-required' }]) {
    const r = rowOf(st)
    assert.deepEqual([r.state, r.via], ['unknown', 'screen'], JSON.stringify(st))
    assert.notEqual(friendOf(st).status, 'online', JSON.stringify(st))
  }
})

test('#6551 還沒查到跟讀不到分開：還沒查的那一列照舊是線上，查了讀不到才是狀態不明，四家都一樣', () => {
  for (const profile of ['grok', 'pi', 'agy', 'claude']) {
    const cwd = '/w/proj'
    const [waiting, unread, noRule] = rowsOf(['1', '2', '3'].map(id => ({ id, profile, cwd })), { 2: null, 3: { state: 'unknown' } })
    assert.deepEqual([waiting.checked, unread.checked, noRule.checked], [false, true, true], profile)
    assert.deepEqual(termFriends([waiting, unread, noRule]).map(f => f.status), ['online', 'unknown', 'unknown'], profile)
    assert.equal(waiting.stateLabel, '狀態未知', profile)
  }
  assert.equal(termFriends([{ id: '9', title: 'x' }])[0].status, 'online', '沒帶狀態的列照舊')
})

test('#6551 輪詢時讀畫面失敗，那一列是 unknown，名單上是狀態不明', async () => {
  const rounds = []
  const p = createTermPoller({
    transport: { termList: async () => [{ id: '1', profile: 'grok', cwd: '/w' }], termStatus: async () => { throw new Error('讀不到畫面') } },
    onUpdate: r => rounds.push(r), setTimer: () => 0, clearTimer: () => {},
  })
  await p.tickNow()
  p.stop()
  assert.deepEqual(rounds.at(-1).map(r => [r.state, r.via]), [['unknown', 'screen']])
  assert.deepEqual(termFriends(rounds.at(-1)).map(f => f.status), ['unknown'])
})

test('#6551 第一輪還沒查完之前，輪詢不送出任何終端列', async () => {
  const rounds = []
  let answer
  const p = createTermPoller({
    transport: { termList: async () => [{ id: '1', profile: 'grok', cwd: '/w' }], termStatus: () => new Promise(r => { answer = r }) },
    onUpdate: r => rounds.push(r), setTimer: () => 0, clearTimer: () => {},
  })
  const round = p.tickNow()
  await new Promise(r => setImmediate(r))
  assert.deepEqual([typeof answer, rounds.length], ['function', 0])
  answer({ state: 'idle' })
  await round
  p.stop()
  assert.deepEqual(termFriends(rounds.at(-1)).map(f => f.status), ['online'])
})

test('#6551 終端列用名單同一套狀態字：等你回答是暫離、不再寫成忙碌，讀不到是狀態不明', () => {
  const got = Object.fromEntries(['idle', 'busy', 'waiting_user', 'unknown'].map(state => [state, friendOf({ state }).status]))
  assert.deepEqual(got, { idle: 'online', busy: 'busy', waiting_user: 'away', unknown: 'unknown' })
  for (const s of Object.values(got)) assert.ok(SCREEN_STATUS[s], s)
  assert.equal(friendOf({ state: 'waiting_user' }).termBadge, '等你回答')
  assert.equal(composerView(rowOf({ state: 'waiting_user' })).mode, 'blocked', '等你回答時照舊不能送字')
  assert.equal(composerView(rowOf(undefined)).mode, 'ready', '狀態不明照舊可以送字')
})

test('#6551 別的終端不走 Grok 的來源，狀態照後端回的', () => {
  for (const profile of ['pi', 'agy', 'claude', 'constructor']) {
    const r = rowOf({ state: 'waiting_user', prompt: PROMPT }, profile)
    assert.deepEqual([r.state, r.via], ['waiting_user', null], profile)
    assert.equal(rowOf(undefined, profile).state, 'unknown', profile)
  }
})

const PID = n => `p_${String(n).padStart(20, '0')}`
const agent = (n, over) => ({ name: `甲${n}`, engine: 'pi', status: 'busy', cwd_label: 'proj', partner_id: PID(n), ...over })
const paneStatus = (agents, st = { state: 'unknown' }, profile = 'pi', node = 'T') =>
  termFriends([rowOf(st, profile)], { selfNode: 'T', friends: buildFriends([{ id: node, agents }], { selfNode: 'T' }) })[0].status

test('#6551 終端自己判不出忙閒時改讀名單：同一台、同一種、同一個資料夾的夥伴回報什麼就顯示什麼', () => {
  for (const [raw, want] of [['busy', 'busy'], ['idle', 'online'], ['quota', 'quota'], ['login-required', 'login-required']]) assert.equal(paneStatus([agent(1, { status: raw })]), want, raw)
  assert.equal(paneStatus([agent(1, { engine: 'claude', status: 'waiting' })], { state: 'unknown' }, 'claude'), 'away', '別家能回報的也一樣')
  assert.equal(paneStatus([agent(1)], null), 'busy', '讀畫面失敗也看名單')
})

test('#6551 名單對不到、或同一個資料夾有兩位講的不一樣，才是狀態不明', () => {
  const none = 'unknown'
  assert.equal(paneStatus([]), none)
  assert.equal(paneStatus([agent(1, { cwd_label: '別的' })]), none, '資料夾不同')
  assert.equal(paneStatus([agent(1, { engine: 'codex' })]), none, '不是同一種')
  assert.equal(paneStatus([agent(1)], { state: 'unknown' }, 'pi', 'X'), none, '別台的不算')
  assert.equal(paneStatus([agent(1, { online: false })]), none, '離線的不算')
  assert.equal(paneStatus([{ name: 'pi #12（前景）', kind: 'process', engine: 'pi', status: 'running', cwd_label: 'proj' }]), none, '只是掃描到的程序不算')
  assert.equal(paneStatus([agent(1), agent(2, { status: 'idle' })]), none, '兩位講的不一樣')
  assert.equal(paneStatus([agent(1), agent(2)]), 'busy', '兩位講的一樣')
})

test('#6551 終端自己看得到的優先：在等你回答、Grok 讀得到忙閒時不看名單；能不能送字照舊看終端', () => {
  assert.equal(paneStatus([agent(1)], { state: 'waiting_user', prompt: PROMPT }), 'away')
  assert.equal(paneStatus([agent(1, { engine: 'grok' })], { state: 'idle' }, 'grok'), 'online')
  assert.equal(composerView(rowOf({ state: 'unknown' }, 'pi')).mode, 'ready')
})

test('#6551 名單頁把夥伴清單交給終端列', () => {
  const page = fs.readFileSync(fileURLToPath(new URL('../../ui/pages/list/ads-terms.mjs', import.meta.url)), 'utf8')
  const calls = page.match(/termFriends\((?!.*import).*$/gm).filter(l => l.includes('selfNode'))
  assert.equal(calls.length, 2)
  for (const c of calls) assert.match(c, /friends: friends\.value/)
})
