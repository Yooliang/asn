import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { startFakeRelay, fid, withCodes } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const NAME = 'T-ASN'
const members = [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'policy-tw' }] },
].map(withCodes)

test('#3186 收信時查看不看得到的空檔名單重抓了：未讀仍算在名單上那位身上', async () => {
  const relay = await startFakeRelay({ node: 'T', members })
  let asked = 0
  const core = new AsnCore({ transport: httpTransport(relay.url, NAME), store: memStore(), selfNode: 'T', windowName: NAME, isChatVisible: async () => { asked++; await core.refreshRoster(); return false }, pollMs: 60_000, rosterMs: 60_000 })
  await core.start()
  relay.mail(1, { body: '嗨' })
  await core.pull()
  assert.equal(asked, 1)
  assert.equal(core.snapshot().friends.find(f => f.id === fid('W', 'W-政策')).unread, 1)
  await core.stop(); await relay.close()
})
