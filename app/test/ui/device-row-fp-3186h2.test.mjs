import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { normalizeList } from '../../ui/lib/mobile/mobile-known-peers.mjs'
import { createPeerVerify } from '../../ui/lib/device/peer-verify.mjs'
import { FP_MARK_TEXT } from '../../ui/lib/device/fp-mark.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { mountComponent } from '../helpers/render.mjs'

const DEV = (key, label, o = {}) => withIdentity({ key, label, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, vendors: [], buddies: [], ...o })
const DEVICES = [DEV('H', '這支手機', { self: true, phone: true, kind: '手機' }), DEV('W', '工作機'), DEV('K', '客廳機'), DEV('N', '新電腦')]
const RAW = { peers: [{ node: 'W', name: '工作機', confirmed: false, first_seen_ms: 1_700_000_000_000 }, { node: 'K', name: '客廳機', confirmed: true, fp: 'aaaabbbbccccdddd', first_seen_ms: 1_700_000_000_000 }] }
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

function mountList(phone) {
  let pv = null
  const m = mountComponent(SettingsPanel, Vue => {
    if (phone) pv = createPeerVerify({ api: { list: async () => normalizeList(RAW) }, fpShowApi: {}, reactive: Vue.reactive, asnOf: () => [], setIntervalFn: () => 1, clearIntervalFn: () => {} })
    return { ...narrowPanelProps({ kind: 'acct', node: '' }, { phone, acctTab: 'devices' }), st: { devices: DEVICES }, meAv: '', peerVerify: pv }
  })
  return { m, pv: () => pv }
}
const marks = m => Object.fromEntries(m.findAll('[data-dev]').map(row => [row.getAttribute('data-dev'), row.querySelector('.fpm')?.getAttribute('aria-label') ?? '']))

test('#3186 h2：手機的設備清單，認得的電腦列上標已確認／尚未確認指紋，沒紀錄的和本機不標', async () => {
  const { m, pv } = mountList(true)
  try {
    await pv().loadKnown()
    await settle(m)
    assert.deepEqual(marks(m), { H: '', W: FP_MARK_TEXT.phoneOff, K: FP_MARK_TEXT.phoneOn, N: '' })
  } finally { m.unmount() }
})

test('#3186 h2：電腦端的設備清單，電腦列照舊不標', async () => {
  const { m } = mountList(false)
  try {
    await settle(m)
    assert.deepEqual(marks(m), { H: '', W: '', K: '', N: '' })
  } finally { m.unmount() }
})
