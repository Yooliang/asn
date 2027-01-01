import test from 'node:test'
import assert from 'node:assert/strict'

const calls = []
globalThis.AsnAndroid = {}
globalThis.__TAURI__ = { core: { invoke: async cmd => { calls.push(cmd); return {} } } }
const { phoneBarApi, chatBarApi } = await import('../../ui/pages/list/ops-transport.mjs')

test('#3186 手機的功能列指令走手機那套，不叫電腦才有的指令', async () => {
  assert.equal(chatBarApi, undefined)
  const sent = async (name, ...args) => {
    calls.length = 0
    await phoneBarApi[name](...args)
    return calls.join()
  }
  assert.equal(await sent('authStatus'), 'auth_status')
  assert.match(await sent('launchers', ['M1']), /^android_/)
  assert.equal(await sent('partnerOp', {}), 'android_partner_op')
  assert.equal(await sent('partnerOps', []), 'android_partner_ops')
  assert.equal(await sent('partnerArchive', {}), 'android_partner_archive')
  assert.equal(await sent('partnerUsageSince', {}), 'android_partner_usage_since')
  assert.equal(await sent('partnerNote', 'p_0123456789abcdef0123'), 'android_partner_note')
  assert.deepEqual(await phoneBarApi.agentModels(), { models: null })
})
