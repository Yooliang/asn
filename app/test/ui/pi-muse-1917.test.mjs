import { test } from 'node:test'
import assert from 'node:assert/strict'
import { piChoiceFor, piLaunchArgs, providerAuth, providerStates } from '../../ui/lib/launch/pi-models.mjs'
import { buildLaunchRequest, launchPiChoice, launchVendorCards } from '../../ui/lib/mobile/mobile-launch.mjs'
import { accountVendorOf } from '../../ui/lib/partner/partner-vendor.mjs'

const MUSE = { provider: 'meta', model: 'muse-spark-1.3', thinking: true }
const rows = auth => [{ provider: 'meta', state: 'ready', ...(auth ? { auth } : {}) }]
const choice = auth => piChoiceFor('muse', [MUSE], providerStates(rows(auth)), { auth: providerAuth(rows(auth)) })

test('#1917 Muse 經 pi：講清楚是訂閱、是另外計費的金鑰，還是看不出來', () => {
  assert.deepEqual([choice('oauth').ok, choice('oauth').provider, choice('oauth').defaultModel], [true, 'meta', MUSE.model])
  assert.match(choice('oauth').note, /Meta 帳號登入.*用的是 Muse 訂閱/)
  assert.match(choice('api_key').note, /金鑰，照用量另外計費，不是用訂閱/)
  assert.match(choice('').note, /看不出是哪一種/)
  assert.deepEqual(piLaunchArgs('muse', MUSE.model, [MUSE], {}), { provider: 'meta', model: MUSE.model })
  assert.deepEqual(providerAuth([{ provider: 'meta', auth: 'x' }, { provider: 'a b', auth: 'oauth' }, null]), {})
})

test('#1917 Muse 經 pi 還不能用：沒登入講怎麼登入，pi 太舊講要更新', () => {
  assert.match(piChoiceFor('muse', [], { meta: 'not_ready' }).why, /\/login meta.*訂閱.*金鑰.*計費/)
  assert.match(piChoiceFor('muse', [], { meta: 'provider_not_found' }).why, /先更新 pi/)
})

test('#1917 別台沒裝 Muse Code、pi 有 Muse：卡片能選，開出來走 pi；ASN 較舊也一樣', () => {
  const launcher = { profiles: [{ id: 'claude', mode: 'window' }, { id: 'pi', mode: 'window' }], cwd_allow: ['D:/w'], pi_models: [MUSE], launch_model: true, launch_model_vendors: ['claude', 'gemini'] }
  const card = launchVendorCards(launcher).find(c => c.id === 'muse')
  assert.deepEqual([card.disabled, card.profileId, card.badge.text], [false, 'pi', '終端畫面'])
  assert.match(launchPiChoice(card, launcher).note, /看不出是哪一種/)
  const req = buildLaunchRequest({ node: 'H', name: '小繆', cwd: 'D:/w', first: '', profile: 'pi' }, { run: 'pi', row: card, launcher })
  assert.deepEqual([req.profile, req.pi_provider, req.pi_model], ['pi', 'meta', MUSE.model])
  const out = launchVendorCards({ ...launcher, pi_models: [{ provider: 'minimax', model: 'MiniMax-M3' }] }).find(c => c.id === 'muse')
  assert.deepEqual([out.disabled, out.badge.text], [false, '尚未登入'])
  const how = launchPiChoice(out, { ...launcher, pi_models: [{ provider: 'minimax', model: 'MiniMax-M3' }] })
  assert.equal(how.ok, false)
  assert.match(how.why, /\/login meta/)
  const own = { ...launcher, profiles: [...launcher.profiles, { id: 'muse', mode: 'background' }] }
  assert.notEqual(launchVendorCards(own).find(c => c.id === 'muse').profileId, 'pi')
})

test('#1917 經 pi 的 Muse 先不算到 Muse 帳號的額度上', () => {
  assert.equal(accountVendorOf({ engine: 'pi', model: 'meta/muse-spark-1.3' }), '')
})
