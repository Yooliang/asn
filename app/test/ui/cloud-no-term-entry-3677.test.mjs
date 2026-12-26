import test from 'node:test'
import assert from 'node:assert/strict'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import '../helpers/saved-loc-pane.mjs'
import { PID } from '../fake-relay.mjs'
import { CLOUD_AGENT_MACHINE, buildFriends } from '../../ui/lib/roster/roster.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

const agent = (node, name, engine) => ({ name, partner_id: PID(node, name), status: 'idle', cwd_label: '', engine, kind: 'window' })
const friendOf = member => buildFriends([{ name: '某節點', offline_agents: [], ...member }], { selfNode: 'P', selfName: '' })[0]
const cloudFriend = engine => friendOf({ id: 'C', kind: 'other', machine: CLOUD_AGENT_MACHINE, agents: [agent('C', '小雲', engine)] })
const windowFriend = () => friendOf({ id: 'H', kind: 'claude', machine: 'Windows 11', agents: [agent('H', '小克', 'claude')] })

const DESKTOP = { active: true, toolbar: true, agentApi: {} }
const PHONE = { active: true, viewActive: true, noBar: true, phone: true }

async function openPane(friend, shell) {
  const asked = []
  const remoteViewApi = { available: async node => { asked.push(node); return true } }
  const m = mountComponent(ChatPane, V => V.reactive({ friend, log: [], selfNode: 'P', remoteViewApi, ...shell }))
  for (let i = 0; i < 10; i++) { await new Promise(r => setImmediate(r)); await m.nextTick() }
  return { m, asked }
}

test('#3677 雲端夥伴在線、電腦端回可以看：電腦版右上沒有「終端」圓鈕，動作列那一格不可按', async () => {
  for (const engine of ['claude', 'agent']) {
    const friend = cloudFriend(engine)
    assert.equal(friend.cloudNode, true)
    assert.notEqual(friend.status, 'offline')
    const { m, asked } = await openPane(friend, DESKTOP)
    try {
      assert.deepEqual(asked, ['C'])
      assertNoEl(m, '.mbtn[data-slot="term"]', engine)
      assert.equal(m.find('.abtn[data-slot="window"]').getAttribute('aria-disabled'), 'true', engine)
      await m.trigger(m.find('.abtn[data-slot="window"]'), 'click')
      assertNoEl(m, '.term-remote', engine)
    } finally { m.unmount() }
  }
})

test('#3677 雲端夥伴在線、電腦端回可以看：手機沒有「訊息／終端」切換', async () => {
  for (const engine of ['claude', 'agent']) {
    const { m, asked } = await openPane(cloudFriend(engine), PHONE)
    try {
      assert.deepEqual(asked, ['C'])
      assertNoEl(m, '.m-term-switch', engine)
    } finally { m.unmount() }
  }
})

test('#3677 對照：別台電腦上的 Claude 視窗、電腦端回可以看，終端入口照常出現', async () => {
  const friend = windowFriend()
  assert.equal(friend.cloudNode, undefined)
  const desktop = await openPane(friend, DESKTOP)
  try {
    assert.ok(desktop.m.find('.mbtn[data-slot="term"]'))
    assert.equal(desktop.m.find('.abtn[data-slot="window"]').getAttribute('aria-disabled'), null)
  } finally { desktop.m.unmount() }
  const phone = await openPane(friend, PHONE)
  try {
    assert.equal(phone.m.find('.m-term-switch')?.getAttribute('aria-label'), '終端')
  } finally { phone.m.unmount() }
})
