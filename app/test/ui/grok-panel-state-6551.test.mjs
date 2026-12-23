import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { STATE_SOURCES } from '../../ui/lib/partner/partner-state.mjs'
import { SCREEN_STATUS } from '../../ui/lib/partner/partner-status.mjs'
import { createTermPoller, rowsOf } from '../../ui/lib/term/term-panel.mjs'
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

test('#6551 讀不到、沒查到或看不懂的結果是 unknown，不是閒置', () => {
  for (const st of [undefined, null, {}, { state: '' }, { state: null }, { state: 'frobnicate' }, { state: 'login-required' }]) {
    const r = rowOf(st)
    assert.deepEqual([r.state, r.via], ['unknown', 'screen'], JSON.stringify(st))
    assert.notEqual(friendOf(st).status, 'online', JSON.stringify(st))
  }
})

test('#6551 輪詢時讀畫面失敗，那一列是 unknown', async () => {
  const rounds = []
  const p = createTermPoller({
    transport: { termList: async () => [{ id: '1', profile: 'grok', cwd: '/w' }], termStatus: async () => { throw new Error('讀不到畫面') } },
    onUpdate: r => rounds.push(r), setTimer: () => 0, clearTimer: () => {},
  })
  await p.tickNow()
  p.stop()
  assert.deepEqual(rounds.at(-1).map(r => [r.state, r.via]), [['unknown', 'screen']])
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
