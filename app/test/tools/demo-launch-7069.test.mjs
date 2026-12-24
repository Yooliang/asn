import test from 'node:test'
import assert from 'node:assert/strict'
import { renameDevice } from '../../ui/lib/device/device-rename.mjs'
import { trackLaunch } from '../../ui/lib/mobile/launch-track.mjs'
import { launchDisableReason, remoteModelRows } from '../../ui/lib/partner/partner-launch-ui.mjs'
import { splitMachines } from '../../ui/lib/device/remote-machines.mjs'
import { demoCore } from '../helpers/demo-home.mjs'

const launchers = async invoke => splitMachines(await invoke('relay_launchers', { ids: null }))

test('#7069 示範站開新夥伴：辦公室選得到、有模型與工作資料夾可選，手機照舊不能選', async () => {
  const { core, invoke } = await demoCore()
  const { launchers: remoteLaunchers, machines: remoteMachines } = await launchers(invoke)
  const ctx = { selfNode: 'P', partnerModels: [], remoteLaunchers, remoteMachines, friends: [...core.friends.values()], asn: core.asn }
  assert.equal(launchDisableReason('Q', ctx), '')
  assert.ok(remoteModelRows(remoteLaunchers.Q).length > 0)
  assert.ok(remoteLaunchers.Q.cwd_allow.length > 0)
  assert.notEqual(launchDisableReason('M1', ctx), '')
})

test('#7069 示範站替辦公室開新夥伴：走到「已經開好了」，新夥伴在名單上、能對話', async () => {
  const { core, friendIds, newcomer, invoke } = await demoCore()
  const before = friendIds()
  const { id } = await invoke('relay_launch', { body: { node: 'Q', name: '小幫手', cwd: 'D:/work', first_message: null, profile: 'claude' } })
  const shown = []
  let clock = 0
  const done = await trackLaunch({ id, node: 'Q', name: '小幫手', model: '' }, {
    api: { launchers: ids => invoke('relay_launchers', { ids }) }, friends: () => [...core.friends.values()], launcherOf: () => null,
    refreshRoster: () => core.refreshRoster(), onUpdate: v => shown.push(v.text), alive: () => true, now: () => clock, sleep: async ms => { clock += ms },
  })
  assert.equal(done, true)
  assert.match(shown.at(-1), /「小幫手」已經開好了/)
  assert.deepEqual(await core.send(newcomer(before).id, '你好'), { ok: true })
})

test('#7069 示範站在這台開新夥伴：出現在這台底下；名字已經有人用就說明', async () => {
  const { core, friendIds, newcomer, invoke } = await demoCore()
  const before = friendIds()
  await invoke('partner_launch_local', { req: { profile: 'codex', name: '測試員', cwd: 'D:/work', first_message: '' } })
  await core.refreshRoster()
  const opened = newcomer(before)
  assert.deepEqual([opened.node, opened.nick, opened.engine], ['P', '測試員', 'codex'])
  await assert.rejects(invoke('partner_launch_local', { req: { profile: 'claude', name: '測試員', cwd: 'D:/work' } }).catch(e => { throw new Error(String(e)) }), /這個名字已經有一位夥伴在用了/)
})

test('#7069 示範站設備改名：名單換成新名字，改這台時一併換掉自己的名字', async () => {
  const { core, invoke } = await demoCore()
  assert.equal((await renameDevice(invoke, { node: 'Q', name: ' 會議室 ' })).name, '會議室')
  await core.refreshRoster()
  assert.equal(core.nodeNames.Q, '會議室')
  assert.deepEqual(await renameDevice(invoke, { node: 'P', name: '客廳電腦' }), { ok: true, name: '客廳電腦', changed: true, self_renamed: true, window_name: '客廳電腦' })
})

test('#7069 示範站手機改設備名字：名單也換成新名字', async () => {
  const { core, invoke } = await demoCore()
  assert.equal((await renameDevice(invoke, { node: 'Q', name: '會議室', phone: true })).name, '會議室')
  await core.refreshRoster()
  assert.equal(core.nodeNames.Q, '會議室')
})
