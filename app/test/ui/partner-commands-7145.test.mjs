import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { COMMANDS_NONE_REASK_MS, COMMANDS_REASK_MS, commandListOf, createPartnerCommands } from '../../ui/lib/partner/partner-commands.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const LIST = { hash: 'x', commands: [{ name: 'compact', source: 'builtin', description: '壓縮目前的對話' }, { name: 'model', source: 'builtin', description: '' }], models: ['opus'] }
const WANT = { commands: LIST.commands, models: LIST.models }
const id = n => `p_${String(n).padStart(20, '0')}`
const mate = (o = {}) => ({ id: 'M1/a', node: 'M1', agent: 'a', nick: 'a', engine: 'claude', status: 'idle', modLoaded: true, partnerId: id(1), ...o })

function setup(answer = async () => LIST, o = {}) {
  const asked = [], logs = []
  let t = 1_000
  const api = { partnerCommandsLocal: async who => { asked.push(who); return answer(asked.length) } }
  const { commandsFor } = createPartnerCommands({ api, selfNode: () => 'M1', now: () => t, log: m => logs.push(m), ...o })
  return { commandsFor, asked, logs, pass: ms => { t += ms } }
}

test('#7145 第一次才去讀；60 秒內直接用手上的，過了先用舊的、同時換新的', async () => {
  const s = setup(async n => (n === 1 ? LIST : { ...LIST, models: ['haiku'] }))
  const first = s.commandsFor(mate())
  assert.equal(typeof first.then, 'function')
  assert.deepEqual(await first, WANT)
  s.pass(COMMANDS_REASK_MS - 1)
  assert.deepEqual(s.commandsFor(mate()), WANT)
  assert.equal(s.asked.length, 1)
  s.pass(1)
  assert.deepEqual(s.commandsFor(mate()), WANT, '舊的先用，不用等')
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(s.commandsFor(mate()).models, ['haiku'], '下一次打字換上新的')
  assert.deepEqual(s.asked, [id(1), id(1)])
})

test('#7145 還沒回來時連打幾個字只問一次；兩位夥伴各問各的', async () => {
  const s = setup()
  const all = [s.commandsFor(mate()), s.commandsFor(mate()), s.commandsFor(mate({ partnerId: id(2) }))]
  await Promise.all(all)
  assert.deepEqual(s.asked, [id(1), id(2)])
})

test('#7145 不是這一台、不是 Claude、外掛沒載入、群組、沒有代號、這個平台沒有這個指令：不問、直接當沒有', () => {
  const s = setup()
  for (const o of [{ node: 'M2' }, { engine: 'codex' }, { engine: 'acp' }, { modLoaded: false }, { modLoaded: null }, { room: true }, { partnerId: '' }]) assert.equal(s.commandsFor(mate(o)), null, JSON.stringify(o))
  assert.equal(s.commandsFor(null), null)
  assert.equal(setup(undefined, { selfNode: () => '' }).commandsFor(mate({ node: '' })), null, '還不知道自己是哪一台')
  assert.equal(setup(undefined, { api: undefined }).commandsFor(mate()), null)
  assert.deepEqual(s.asked, [])
})

test('#7145 沒有清單只記幾秒；讀不到不記，下次再問', async () => {
  const none = setup(async () => null)
  assert.equal(await none.commandsFor(mate()), null)
  assert.equal(none.commandsFor(mate()), null)
  assert.equal(none.asked.length, 1)
  none.pass(COMMANDS_NONE_REASK_MS)
  await none.commandsFor(mate())
  assert.equal(none.asked.length, 2)

  const cleared = setup(async n => (n === 1 ? null : LIST))
  assert.equal(await cleared.commandsFor(mate()), null)
  cleared.pass(COMMANDS_NONE_REASK_MS)
  assert.deepEqual(await cleared.commandsFor(mate()), WANT, '剛清空、清單晚一點才寫好：不用等一分鐘')
  assert.ok(COMMANDS_NONE_REASK_MS <= 5_000)

  const bad = setup(async n => { if (n === 1) throw new Error('壞了'); return LIST })
  await assert.rejects(bad.commandsFor(mate()), /壞了/)
  assert.deepEqual(bad.logs, ['partner command list unreadable: 壞了'])
  assert.deepEqual(await bad.commandsFor(mate()), WANT)
})

test('#7145 一直沒回應就算讀不到，不會卡住', async () => {
  const s = setup(() => new Promise(() => {}), { timeoutMs: 5 })
  await assert.rejects(s.commandsFor(mate()), /timed out/)
  const again = s.commandsFor(mate())
  assert.equal(s.asked.length <= 2, true)
  await assert.rejects(again, /timed out/)
  assert.equal(s.asked.length, 2, '逾時之後再打字會重問')
})

test('#7145 舊清單在更新失敗時照用，不丟沒人接的錯誤', async () => {
  const s = setup(async n => { if (n > 1) throw new Error('壞了'); return LIST })
  await s.commandsFor(mate())
  s.pass(COMMANDS_REASK_MS)
  assert.deepEqual(s.commandsFor(mate()), WANT)
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(s.commandsFor(mate()), WANT)
  assert.equal(s.logs.length, 1)
})

test('#7145 回來的東西不像清單：當沒有', () => {
  for (const r of [null, undefined, 'x', {}, { commands: [] }, { commands: [{}, { name: '' }, null] }]) assert.equal(commandListOf(r), null, JSON.stringify(r))
  assert.deepEqual(commandListOf({ commands: [{ name: 'a' }, null], models: ['m', 3, ''] }), { commands: [{ name: 'a' }], models: ['m'] })
})

test('#7145 接到真的聊天窗：打 / 讀這位夥伴的清單並跳出來，換到別台的夥伴不跳', async () => {
  const s = setup()
  let state
  const Shell = { inheritAttrs: false, render() { return globalThis.Vue.h(ChatPane, { ...this.$attrs, friend: state.friend }) } }
  const m = mountComponent(Shell, V => { state = V.reactive({ friend: mate() }); return { log: [], active: true, commandsFor: s.commandsFor } })
  const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
  try {
    await settle()
    const type = async text => { const b = m.find('.composer textarea'); b.value = text; b.selectionStart = b.selectionEnd = text.length; await m.trigger(b, 'input'); await settle() }
    assert.deepEqual(s.asked, [], '打開對話時不先讀')
    await type('/')
    assert.deepEqual(m.findAll('.mention-menu .mention-name').map(e => e.textContent), ['/compact', '/model'])
    assert.deepEqual(s.asked, [id(1)])
    state.friend = mate({ id: 'M2/b', node: 'M2', partnerId: id(2) })
    await settle()
    await type('/')
    assertNoEl(m, '.mention-menu')
    assert.deepEqual(s.asked, [id(1)])
  } finally { m.unmount() }
})

test('#7145 接線：電腦版兩個聊天窗都用同一個出口，Rust 只收夥伴代號、自己找現在的對話', () => {
  for (const f of ['chat/chat.html', 'list/list.html']) assert.match(read(`ui/pages/${f}`), /<chat-pane [^>]*:commands-for="commandsFor"/, f)
  assert.match(read('ui/pages/chat/chat.js'), /createPartnerCommands\(\{ api: chatBarApi, selfNode: \(\) => selfNode\.value \}\)/)
  assert.match(read('ui/pages/list/list.js'), /const \{ commandsFor \} = createPartnerCommands\(\{ api: chatBarApi, selfNode: \(\) => info\.node \}\)/)
  assert.match(read('ui/lib/core/tauri.mjs'), /partnerCommandsLocal: partnerId => invoke\('partner_commands_local', \{ partnerId \}\)/)
  const cmd = read('src-tauri/src/lib/partner_cmds.rs').split('async fn partner_commands_local(')[1].split('\n}\n')[0]
  assert.match(cmd, /^m: State<'_, bridge::Manager>, partner_id: partner::id::PartnerId\)/)
  assert.match(cmd, /let Ok\(session\) = live_partner::live_session\(&m, &partner_id\) else \{ return Ok\(None\) \};/)
  assert.match(cmd, /command_list::read_for\(&launch::tasks::status_dir\(\), &session\.to_string\(\)\)/)
  const lib = read('src-tauri/src/lib.rs')
  assert.match(lib, /partner_cmds::partner_commands_local,/)
})
