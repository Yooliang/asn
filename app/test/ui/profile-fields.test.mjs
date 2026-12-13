import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PROFILE_ERR_CLEAR_MS, profileAccountText, profileFieldsState } from '../../ui/lib/settings/profile-fields.mjs'
import { checkName } from '../../ui/lib/onboard/onboard.mjs'

const ref = value => ({ value })

function setup({ name = '小明', api = {}, errorText = e => `錯:${e.message}` } = {}) {
  const calls = []
  const timers = []
  const state = { name }
  const fullApi = {
    setAccountName: async v => { calls.push(['setAccountName', v]); return v },
    ...api,
  }
  const f = profileFieldsState(ref, fullApi, errorText, { accountName: () => state.name, setAccountName: v => { calls.push(['setName', v]); state.name = v }, later: (fn, ms) => { timers.push([fn, ms]) } })
  return { f, calls, timers, state }
}

test('名字：不合格就還原成目前的名字、顯示錯誤，一段時間後自己清掉，不呼叫後台', async () => {
  const { f, calls, timers } = setup()
  f.nameDraft.value = '   '
  await f.commitName()
  assert.ok(f.nameErr.value.length > 0)
  assert.equal(f.nameDraft.value, '小明')
  assert.deepEqual(calls, [])
  assert.equal(timers.length, 1)
  assert.equal(timers[0][1], PROFILE_ERR_CLEAR_MS)
  timers[0][0]()
  assert.equal(f.nameErr.value, '')
})

test('名字：沒改就不呼叫後台，草稿還原乾淨', async () => {
  const { f, calls } = setup()
  f.nameDraft.value = '小明'
  f.nameErr.value = '舊的錯誤'
  await f.commitName()
  assert.deepEqual(calls, [])
  assert.equal(f.nameErr.value, '')
  assert.equal(f.nameDraft.value, '小明')
})

test('名字：改了就存後台，存成的值同時交給殼與草稿，錯誤清空', async () => {
  const { f, calls, state } = setup({ api: { setAccountName: async v => { calls2.push(v); return `${v}（已存）` } } })
  const calls2 = []
  f.nameDraft.value = '小華'
  f.nameErr.value = '上一次的錯誤'
  await f.commitName()
  assert.deepEqual(calls2, ['小華'])
  assert.equal(state.name, '小華（已存）')
  assert.equal(f.nameDraft.value, '小華')
  assert.equal(f.nameErr.value, '')
  assert.deepEqual(calls.filter(c => c[0] === 'setName'), [['setName', '小華（已存）']])
})

test('名字：後台失敗就還原草稿並顯示白話錯誤，不留成「看起來存好了」', async () => {
  const { f, state, timers } = setup({ api: { setAccountName: async () => { throw new Error('連線逾時') } } })
  f.nameDraft.value = '小華'
  await f.commitName()
  assert.equal(f.nameErr.value, '錯:連線逾時')
  assert.equal(f.nameDraft.value, '小明')
  assert.equal(state.name, '小明')
  assert.equal(timers.length, 1)
})

test('叫醒上限已拿掉（#3539）：共用狀態只剩名字，不讀也不存叫醒上限', async () => {
  const { f, calls } = setup()
  assert.deepEqual(Object.keys(f).sort(), ['commitName', 'nameDraft', 'nameErr'])
  f.nameDraft.value = '小華'
  await f.commitName()
  assert.equal(calls.some(c => /AiWakeLimit/.test(c[0])), false)
  const src = fs.readFileSync(new URL('../../ui/lib/settings/profile-fields.mjs', import.meta.url), 'utf8')
  assert.ok(!/AiWakeLimit|ai-wake-limit/.test(src))
  assert.equal(fs.existsSync(new URL('../../ui/lib/settings/ai-wake-limit.mjs', import.meta.url)), false)
})

function legacyPhoneProfile({ api, errorText, state, later }) {
  const nameErr = ref('')
  const nameDraft = ref('')
  const commitName = async () => {
    const c = checkName(nameDraft.value)
    if (!c.ok) { nameErr.value = c.error; nameDraft.value = state.account; later(() => { nameErr.value = '' }, 5000); return }
    const typed = c.name
    if (typed === state.account) { nameDraft.value = state.account; nameErr.value = ''; return }
    try { state.account = await api.setAccountName(typed); nameErr.value = ''; nameDraft.value = typed }
    catch (e) { nameDraft.value = state.account; nameErr.value = errorText(e); later(() => { nameErr.value = '' }, 5000) }
  }
  return { nameDraft, nameErr, commitName }
}

const flush = () => new Promise(r => setTimeout(r, 0))

async function runScenario(make, steps) {
  const calls = []
  const timers = []
  const state = { account: '小明', failName: false }
  const api = {
    setAccountName: async v => { calls.push(['setAccountName', v]); if (state.failName) throw new Error('名字存不了'); return `${v}`.trim() },
  }
  const pending = []
  const later = (fn, ms) => { timers.push(ms); pending.push(fn) }
  const f = make({ api, errorText: e => `錯:${e.message}`, state, later })
  const trace = []
  for (const [kind, value] of steps) {
    while (pending.length) pending.shift()()
    if (kind === 'name') { f.nameDraft.value = value; await f.commitName() }
    else Object.assign(state, value)
    await flush()
    trace.push(JSON.stringify({ kind, nameDraft: f.nameDraft.value, nameErr: f.nameErr.value, account: state.account, calls: [...calls], timers: [...timers] }))
  }
  return trace
}

const SCENARIO = [
  ['name', '   '], ['name', '小明'], ['name', '小華'], ['name', ' 阿華 '], ['flag', { failName: true }], ['name', '小美'], ['flag', { failName: false }],
  ['name', 'x'.repeat(80)],
]

test('手機零差異：共用的 profileFieldsState 與搬家前 m.js 裡的名字程式，逐步比對狀態、後台呼叫與清錯誤的計時，完全一樣', async () => {
  const before = await runScenario(legacyPhoneProfile, SCENARIO)
  const after = await runScenario(env => profileFieldsState(ref, env.api, env.errorText, { accountName: () => env.state.account, setAccountName: v => { env.state.account = v }, later: env.later }), SCENARIO)
  assert.equal(before.length, SCENARIO.length)
  assert.deepEqual(after, before)
  const last = JSON.parse(before.at(-1))
  assert.ok(last.timers.length > 0 && last.calls.length > 0, '情境真的走過錯誤與存檔')
})

test('手機零差異：m.js 只剩接線——名字的邏輯不在 m.js，回傳給畫面的名稱一個沒少', () => {
  const js = fs.readFileSync(new URL('../../ui/pages/m/m.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(js, /const \{ nameDraft, nameErr, commitName \} = profileFieldsState\(ref, authApi, plainMessage, \{ accountName: \(\) => myName\.value, setAccountName: v => \{ ownerName\.value = v \} \}\)/)
  assert.match(js, /const accountText = computed\(\(\) => profileAccountText\(acct\.value\)\)/)
  assert.match(js, /acct, nameDraft, nameErr, commitName,/)
  assert.match(js, /watch\(myName, v => \{ nameDraft\.value = v \}, \{ immediate: true \}\)/)
  assert.ok(!/checkAiWakeLimit|authApi\.(set|get)AiWakeLimit|checkName\(|authApi\.setAccountName/.test(js))
})
