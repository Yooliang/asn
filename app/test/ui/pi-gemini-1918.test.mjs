import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cleanPiModels, piChoiceFor, piLaunchArgs, piStandIn } from '../../ui/lib/launch/pi-models.mjs'
import { buildLaunchRequest, launchVendorCards, PI_ONLY_CHANNELS } from '../../ui/lib/mobile/mobile-launch.mjs'
import { autoRunFor } from '../../ui/lib/launch/auto-run.mjs'
import { PI_LOGIN_NAMES } from '../../ui/lib/account/pi-logins.mjs'
import { accountVendorOf } from '../../ui/lib/partner/partner-vendor.mjs'

const KEY = { provider: 'google', model: 'gemini-3.8-flash', thinking: true }
const PLAN = { provider: 'google-ai-ultra', model: 'gemini-4-carbon', thinking: true }

test('#1918 Gemini 經 pi：有 Ultra 訂閱用訂閱，只有金鑰用金鑰，畫面講清楚是哪一種', () => {
  const both = piChoiceFor('gemini', [KEY, PLAN], { google: 'ready', 'google-ai-ultra': 'ready' })
  assert.deepEqual([both.ok, both.provider, both.defaultModel], [true, 'google-ai-ultra', 'gemini-4-carbon'])
  assert.match(both.note, /Google AI Ultra 訂閱/)
  const key = piChoiceFor('gemini', [KEY], { google: 'ready', 'google-ai-ultra': 'not_ready' })
  assert.deepEqual([key.ok, key.provider, key.models.length], [true, 'google', 1])
  assert.match(key.note, /API 金鑰，照用量計費，不是用訂閱額度/)
  assert.equal(piChoiceFor('gemini', [KEY], { google: 'ready', 'google-ai-ultra': 'provider_not_found' }).provider, 'google', '舊版 pi 沒有訂閱登入，金鑰照樣能用')
  assert.deepEqual(piLaunchArgs('gemini', KEY.model, [KEY], {}), { provider: 'google', model: KEY.model })
  assert.equal(piLaunchArgs('gemini', PLAN.model, [KEY], {}), null)
})

const LISTED = readFileSync(new URL('../fixtures/pi-models-1.12.0.txt', import.meta.url), 'utf8').split('\n').slice(1).filter(Boolean).map(l => l.split(/\s+/)).map(([provider, model]) => ({ provider, model }))

test('#1918 Gemini 經 pi 沒特別選型號：跟 pi 自己的預設一樣；沒有那一個也不會拿到做研究、機器人用的', () => {
  const pick = (provider, without = []) => piChoiceFor('gemini', LISTED.filter(m => m.provider === provider && !without.includes(m.model)), { [provider]: 'ready' }).defaultModel
  assert.equal(LISTED.filter(m => m.provider === 'google').length, 25)
  assert.equal(pick('google'), 'gemini-4-argon')
  assert.equal(pick('google-ai-ultra'), 'gemini-helium')
  assert.equal(pick('google', ['gemini-4-argon']), 'gemini-2.5-flash')
  assert.equal(pick('google-ai-ultra', ['gemini-helium']), 'gemini-3.5-flash-lite')
  const odd = ['gemma-4-31b-it', 'gemini-robotics-er-2-preview'].map(model => ({ provider: 'google', model }))
  assert.equal(piChoiceFor('gemini', odd, { google: 'ready' }).defaultModel, 'gemma-4-31b-it')
  assert.equal(piChoiceFor('gemini', [], { google: 'not_ready' }).defaultModel, '')
})

test('#1918 經 pi 沒特別選型號：各家拿到的是自己的、而且跟 pi 自己的預設一樣，不會照字母拿第一個', () => {
  const pick = (vendor, provider, without = []) => piChoiceFor(vendor, LISTED.filter(m => m.provider === provider && !without.includes(m.model)), { [provider]: 'ready' }).defaultModel
  assert.equal(pick('claude', 'anthropic'), 'claude-opus-5-5')
  assert.equal(pick('codex', 'openai-codex'), 'gpt-6.2-sol')
  assert.equal(pick('grok', 'xai'), 'grok-4.7')
  assert.equal(pick('minimax', 'minimax'), 'MiniMax-M3')
  assert.equal(pick('minimax', 'minimax', ['MiniMax-M3']), 'MiniMax-M2.7', 'MiniMax 也賣 DeepSeek 的型號，不拿來當預設')
  assert.equal(pick('deepseek', 'deepseek'), 'deepseek-flash', 'DeepSeek 照舊用便宜的那個')
})

test('#1918 Gemini 經 pi 還沒登入：講兩種登入各選哪一個', () => {
  for (const providers of [{}, { google: 'not_ready' }, { google: 'not_ready', 'google-ai-ultra': 'not_ready' }]) {
    const c = piChoiceFor('gemini', [], providers)
    assert.equal(c.ok, false)
    assert.match(c.why, /\/login.*Google AI Ultra plan.*金鑰選「Google」/)
    assert.equal(c.note, '')
  }
})

test('#1918 電腦沒裝 Gemini 自己的程式、pi 有 Gemini：廠牌卡照樣能選，開出來走 pi；裝了的照舊走背景', () => {
  const launcher = { profiles: [{ id: 'claude', mode: 'window' }, { id: 'pi', mode: 'window' }], cwd_allow: ['D:/w'], pi_models: [KEY] }
  const card = launchVendorCards(launcher).find(c => c.id === 'gemini')
  assert.deepEqual([card.disabled, card.profileId, card.badge.text], [false, 'pi', '終端畫面'])
  assert.deepEqual(autoRunFor(card, { piInstalled: true, piReady: true }), { run: 'pi', profile: 'pi', ok: true, why: '' })
  const req = buildLaunchRequest({ node: 'H', name: '小雙', cwd: 'D:/w', first: '', profile: 'pi' }, { run: 'pi', row: card, launcher })
  assert.deepEqual([req.profile, req.pi_provider, req.pi_model], ['pi', 'google', KEY.model])
  const without = launchVendorCards({ ...launcher, pi_models: [{ provider: 'xai', model: 'grok-4.7' }] }).find(c => c.id === 'gemini')
  assert.deepEqual([without.disabled, without.badge.text], [true, '尚未登入'])
  const own = { id: 'gemini', installed: true }
  assert.equal(piStandIn(own, { installed: true, models: [KEY], channels: PI_ONLY_CHANNELS }), own)
  const grok = { id: 'grok', installed: false }
  assert.equal(piStandIn(grok, { installed: true, models: cleanPiModels([{ provider: 'xai', model: 'grok-4.7' }]), channels: PI_ONLY_CHANNELS }), grok)
})

test('#1918 經 pi 的 Gemini 不算到 agy 登入的那個帳號額度上', () => {
  for (const p of ['google', 'google-ai-ultra']) assert.equal(accountVendorOf({ engine: 'pi', model: `${p}/gemini-3.8-flash` }), '')
})

test('#1918 pi 登入那一格：電腦會查的每一家都有名字，Ultra 訂閱登入了也看得到', () => {
  const rust = readFileSync(new URL('../../src-tauri/src/vendors/pi/pi_models.rs', import.meta.url), 'utf8')
  const asked = [...rust.match(/KNOWN_PROVIDERS: \[&str; \d+\] = \[([^\]]*)\]/)[1].matchAll(/"([^"]+)"/g)].map(m => m[1])
  assert.deepEqual(asked.toSorted(), Object.keys(PI_LOGIN_NAMES).toSorted())
  assert.equal(PI_LOGIN_NAMES['google-ai-ultra'], 'Google AI Ultra（Gemini）')
})
