import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PROFILE_ERR_CLEAR_MS, profileAccountText, profileFieldsState } from '../../ui/lib/settings/profile-fields.mjs'
import { checkName } from '../../ui/lib/onboard/onboard.mjs'
import { checkAiWakeLimit } from '../../ui/lib/settings/ai-wake-limit.mjs'

const ref = value => ({ value })

function setup({ name = '小明', api = {}, errorText = e => `錯:${e.message}` } = {}) {
  const calls = []
  const timers = []
  const state = { name }
  const fullApi = {
    setAccountName: async v => { calls.push(['setAccountName', v]); return v },
    getAiWakeLimit: async () => { calls.push(['getAiWakeLimit']); return 20 },
    setAiWakeLimit: async v => { calls.push(['setAiWakeLimit', v]); return v },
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

test('叫醒上限：不合格就顯示錯誤、重新讀回後台的值，不送出', async () => {
  const { f, calls, timers } = setup({ api: { getAiWakeLimit: async () => 7 } })
  f.wakeDraft.value = '999'
  await f.commitWake()
  assert.ok(f.wakeErr.value.length > 0)
  assert.ok(!calls.some(c => c[0] === 'setAiWakeLimit'))
  await new Promise(r => setTimeout(r, 0))
  assert.equal(f.wakeDraft.value, '7')
  assert.equal(timers.length, 1)
})

test('叫醒上限：合格就存後台，草稿換成後台回的值，錯誤清空', async () => {
  const { f, calls } = setup({ api: { setAiWakeLimit: async v => v + 1 } })
  f.wakeErr.value = '舊的錯誤'
  f.wakeDraft.value = '5'
  await f.commitWake()
  assert.equal(f.wakeDraft.value, '6')
  assert.equal(f.wakeErr.value, '')
  assert.deepEqual(calls.filter(c => c[0] === 'getAiWakeLimit'), [])
})

test('叫醒上限：後台失敗就顯示白話錯誤並讀回原值', async () => {
  const { f, timers } = setup({ api: { setAiWakeLimit: async () => { throw new Error('沒登入') }, getAiWakeLimit: async () => 12 } })
  f.wakeDraft.value = '5'
  await f.commitWake()
  assert.equal(f.wakeErr.value, '錯:沒登入')
  await new Promise(r => setTimeout(r, 0))
  assert.equal(f.wakeDraft.value, '12')
  assert.equal(timers.length, 1)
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
  const wakeDraft = ref('20'), wakeErr = ref('')
  const commitWake = async () => {
    const c = checkAiWakeLimit(wakeDraft.value)
    if (!c.ok) { wakeErr.value = c.error; later(() => { wakeErr.value = '' }, 5000); void loadWake(); return }
    try { wakeDraft.value = String(await api.setAiWakeLimit(c.value)); wakeErr.value = '' }
    catch (e) { wakeErr.value = errorText(e); later(() => { wakeErr.value = '' }, 5000); void loadWake() }
  }
  const loadWake = () => api.getAiWakeLimit().then(n => { wakeDraft.value = String(n) }).catch(() => {})
  return { nameDraft, nameErr, commitName, wakeDraft, wakeErr, commitWake, loadWake }
}

const flush = () => new Promise(r => setTimeout(r, 0))

async function runScenario(make, steps) {
  const calls = []
  const timers = []
  const state = { account: '小明', failName: false, failWake: false, failLoad: false, wake: 20 }
  const api = {
    setAccountName: async v => { calls.push(['setAccountName', v]); if (state.failName) throw new Error('名字存不了'); return `${v}`.trim() },
    getAiWakeLimit: async () => { calls.push(['getAiWakeLimit']); if (state.failLoad) throw new Error('讀不到'); return state.wake },
    setAiWakeLimit: async v => { calls.push(['setAiWakeLimit', v]); if (state.failWake) throw new Error('上限存不了'); state.wake = v; return v },
  }
  const pending = []
  const later = (fn, ms) => { timers.push(ms); pending.push(fn) }
  const f = make({ api, errorText: e => `錯:${e.message}`, state, later })
  const trace = []
  for (const [kind, value] of steps) {
    while (pending.length) pending.shift()()
    if (kind === 'name') { f.nameDraft.value = value; await f.commitName() }
    else if (kind === 'wake') { f.wakeDraft.value = value; await f.commitWake() }
    else if (kind === 'load') await f.loadWake()
    else Object.assign(state, value)
    await flush()
    trace.push(JSON.stringify({ kind, nameDraft: f.nameDraft.value, nameErr: f.nameErr.value, wakeDraft: f.wakeDraft.value, wakeErr: f.wakeErr.value, account: state.account, wake: state.wake, calls: [...calls], timers: [...timers] }))
  }
  return trace
}

const SCENARIO = [
  ['load'], ['name', '   '], ['name', '小明'], ['name', '小華'], ['name', ' 阿華 '], ['flag', { failName: true }], ['name', '小美'], ['flag', { failName: false }],
  ['wake', '999'], ['wake', 'abc'], ['wake', '5'], ['wake', ' 0 '], ['flag', { failWake: true }], ['wake', '7'], ['flag', { failWake: false, failLoad: true }], ['load'], ['wake', '300'], ['name', 'x'.repeat(80)],
]

test('手機零差異：共用的 profileFieldsState 與搬家前 m.js 裡的名字、叫醒上限程式，逐步比對狀態、後台呼叫與清錯誤的計時，完全一樣', async () => {
  const before = await runScenario(legacyPhoneProfile, SCENARIO)
  const after = await runScenario(env => profileFieldsState(ref, env.api, env.errorText, { accountName: () => env.state.account, setAccountName: v => { env.state.account = v }, later: env.later }), SCENARIO)
  assert.equal(before.length, SCENARIO.length)
  assert.deepEqual(after, before)
  const last = JSON.parse(before.at(-1))
  assert.ok(last.timers.length > 0 && last.calls.length > 0, '情境真的走過錯誤與存檔')
})

test('手機零差異：m.js 只剩接線——名字與叫醒上限的邏輯不在 m.js，回傳給畫面的名稱一個沒少', () => {
  const js = fs.readFileSync(new URL('../../ui/pages/m/m.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(js, /const \{ nameDraft, nameErr, commitName, wakeDraft, wakeErr, commitWake, loadWake \} = profileFieldsState\(ref, authApi, plainMessage, \{ accountName: \(\) => myName\.value, setAccountName: v => \{ ownerName\.value = v \} \}\)/)
  assert.match(js, /const accountText = computed\(\(\) => profileAccountText\(acct\.value\)\)/)
  assert.match(js, /acct, nameDraft, nameErr, commitName, wakeDraft, wakeErr, commitWake,/)
  assert.match(js, /watch\(myName, v => \{ nameDraft\.value = v \}, \{ immediate: true \}\)/)
  assert.ok(!/checkAiWakeLimit|authApi\.(set|get)AiWakeLimit|checkName\(|authApi\.setAccountName/.test(js))
})

test('叫醒上限：讀不到就留著預設的 20，不丟錯', async () => {
  const { f } = setup({ api: { getAiWakeLimit: async () => { throw new Error('讀不到') } } })
  await f.loadWake()
  assert.equal(f.wakeDraft.value, '20')
  assert.equal(f.wakeErr.value, '')
})
