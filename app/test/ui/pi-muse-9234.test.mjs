import { test } from 'node:test'
import assert from 'node:assert/strict'
import { piChoiceFor, piLaunchArgs, piStandIn, providerAuth } from '../../ui/lib/launch/pi-models.mjs'
import { buildLaunchRequest, launchVendorCards, PI_ONLY_CHANNELS } from '../../ui/lib/mobile/mobile-launch.mjs'
import { autoRunFor } from '../../ui/lib/launch/auto-run.mjs'
import { modelVendorKey } from '../../ui/lib/roster/vendor-icons.mjs'
import { accountVendorOf } from '../../ui/lib/partner/partner-vendor.mjs'

const META = { provider: 'meta', model: 'muse-spark-1.2', thinking: true }
const row = { id: 'muse', label: 'Muse Code', toolId: 'muse', profileId: 'muse', mode: 'background', installed: false }
const pi = (over = {}) => ({ installed: true, models: [META], providers: { meta: 'ready' }, channels: PI_ONLY_CHANNELS, ...over })

test('#9234 經 pi 用 Muse：開之前寫明是訂閱還是另外計費的金鑰，看不出來就說看不出來', () => {
  const note = auth => piChoiceFor('muse', [META], { meta: 'ready' }, auth).note
  assert.match(note({ meta: 'oauth' }), /Meta 帳號登入，算在 Muse 訂閱裡/)
  assert.match(note({ meta: 'api_key' }), /照用量另外計費，不是用訂閱額度/)
  assert.match(note(undefined), /這裡看不出是哪一種/)
  assert.deepEqual(providerAuth([{ provider: 'meta', state: 'ready', auth: 'oauth' }, { provider: 'xai', state: 'ready' }, { provider: 'google', auth: '別的' }, null]), { meta: 'oauth' })
  assert.deepEqual(piLaunchArgs('muse', META.model, [META]), { provider: 'meta', model: META.model })
})

test('#9234 沒選型號：用 pi 自己給 Meta 的預設，不拿照字母排的第一個；pi 沒列那一個才用第一個', () => {
  const list = ['muse-ember-1.0', 'muse-spark-1.2', 'muse-spark-1.3'].map(model => ({ ...META, model }))
  const chosen = models => piChoiceFor('muse', models, { meta: 'ready' }).defaultModel
  assert.deepEqual([chosen(list), chosen(list.slice(0, 2))], ['muse-spark-1.3', 'muse-ember-1.0'])
})

test('#9234 pi 還沒登入、pi 版本太舊，各有說明', () => {
  assert.match(piChoiceFor('muse', [], { meta: 'not_ready' }).why, /\/login meta.*訂閱.*另外計費/)
  assert.match(piChoiceFor('muse', [], { meta: 'provider_not_found' }).why, /請先更新 pi/)
})

test('#9234 沒裝 Muse Code 才經 pi；裝了就用 Muse Code，沒登入也不改走 pi', () => {
  const via = piStandIn(row, pi())
  assert.deepEqual([via.profileId, via.viaPiOnly, via.installed], ['pi', true, true])
  assert.deepEqual(autoRunFor(via, { piInstalled: true, piReady: true }), { run: 'pi', profile: 'pi', ok: true, why: '' })
  const own = { ...row, installed: true }
  assert.equal(piStandIn(own, pi()), own)
  const out = piStandIn(row, pi({ models: [], providers: { meta: 'not_ready' } }))
  assert.equal(out.piLoggedOut, true)
  assert.match(out.loginAs, /^Meta/)
  assert.equal(piStandIn(row, pi({ models: [], providers: { meta: 'provider_not_found' } })), row)
  assert.equal(piStandIn(row, pi({ installed: false })), row)
})

test('#9234 別台：那台說它收 Muse 才列；沒裝 Muse Code 就用那台的 pi 開', () => {
  const launcher = { profiles: [{ id: 'claude', mode: 'window' }, { id: 'pi', mode: 'window' }], cwd_allow: ['D:/w'], pi_models: [META], launch_model: true, launch_model_vendors: ['claude', 'gemini', 'muse'] }
  const card = launchVendorCards(launcher).find(c => c.id === 'muse')
  assert.deepEqual([card.disabled, card.profileId], [false, 'pi'])
  const req = buildLaunchRequest({ node: 'H', name: '小繆', cwd: 'D:/w', first: '', profile: 'pi' }, { run: 'pi', row: card, launcher })
  assert.deepEqual([req.profile, req.pi_provider, req.pi_model], ['pi', 'meta', META.model])
  const both = launchVendorCards({ ...launcher, profiles: [...launcher.profiles, { id: 'muse', label: 'Muse Code', mode: 'background', engine: 'acp' }] }).filter(c => /muse/i.test(c.label))
  assert.deepEqual(both.map(c => [c.id, c.profileId]), [['muse', 'muse']], '兩種都有也只出一張，用 Muse Code 開')
  assert.equal(launchVendorCards({ ...launcher, launch_model_vendors: ['claude', 'gemini'] }).find(c => c.id === 'muse'), undefined)
})

test('#9234 名單：經 pi 的 Muse 用 Muse 的圖，不算到別的 Muse 帳號上；別家轉賣的 Llama 不算 Muse', () => {
  assert.equal(modelVendorKey('meta/muse-spark-1.2'), 'muse')
  assert.equal(modelVendorKey('openrouter/meta-llama/llama-4'), null)
  assert.equal(accountVendorOf({ engine: 'pi', model: 'meta/muse-spark-1.2' }), '')
})
