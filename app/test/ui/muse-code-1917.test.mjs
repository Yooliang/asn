import { test } from 'node:test'
import assert from 'node:assert/strict'
import { infoRows } from '../../ui/lib/partner/partner-ops.mjs'
import { acpListVendor, acpListWhere, opDialogText } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { speakerStates } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { launchVendorCards } from '../../ui/lib/mobile/mobile-launch.mjs'
import { remoteGuideRows } from '../../ui/lib/device/remote-guide.mjs'
import { modelVendorKey } from '../../ui/lib/roster/vendor-icons.mjs'
import { loginNote } from '../../ui/lib/call/head-tone.mjs'

const local = { node: 'H', engine: 'muse-code', agent: '小繆', nick: '小繆', device: '工作機' }

test('詳情的引擎寫 Muse，不露出內部的引擎名；電腦上的和雲端的都一樣', () => {
  for (const engine of ['muse-code', 'muse']) {
    assert.deepEqual(infoRows({ engine }).filter(r => r.label === '引擎'), [{ label: '引擎', value: 'Muse' }])
  }
})

test('切換型號：電腦上的 Muse 讀得到清單，向那一家要；雲端的不走這條', () => {
  assert.equal(acpListVendor(local, { selfNode: 'H' }), 'muse')
  assert.equal(acpListWhere(local, { selfNode: 'W', canReadRemote: true }), 'remote')
  assert.equal(acpListVendor({ ...local, engine: 'muse' }, { selfNode: 'H' }), '')
  assert.match(opDialogText('model', '小繆', '', 'acp').points[1], /Muse 直接換，不會重開/)
})

test('群組頭像：電腦上的 Muse 用 Muse 的圖', () => {
  const m = [{ key: 'H~a', kind: 'ai', member: '~a', engine: 'muse-code' }]
  assert.equal(speakerStates(m)['H~a']?.vendor, 'muse')
})

test('經 pi 用 Meta 帳號的算 Muse；別家轉賣的 Llama 不算', () => {
  assert.equal(modelVendorKey('meta/muse-spark-1.2'), 'muse')
  assert.equal(modelVendorKey('openrouter/meta-llama/llama-4'), null)
  assert.equal(modelVendorKey('meta-llama/llama-4'), null)
})

test('要重新登入：講出指令和要用哪個帳號', () => {
  assert.match(loginNote(local), /「工作機」.*muse login.*Meta 帳號/)
  for (const engine of ['grok', 'muse']) assert.doesNotMatch(loginNote({ ...local, engine, agent: 'muse審稿' }), /muse login/, engine)
})

const card = launcher => launchVendorCards(launcher).find(c => c.id === 'muse')
const base = { enabled: true, profiles: [], launch_model: true }

test('別台的 ASN 還不認得 Muse：說要先更新，不說沒安裝', () => {
  assert.equal(card({ ...base, launch_model_vendors: ['claude', 'gemini'] }).badge.text, 'ASN 要先更新')
  assert.equal(card({ ...base, launch_model_vendors: ['claude', 'gemini'] }).disabled, true)
  assert.equal(card({ ...base, launch_model_vendors: ['claude', 'gemini', 'muse'] }).badge.text, '尚未安裝')
})

test('別台沒有回報 Muse：引導不列它，也不說沒裝', () => {
  const d = vendors => ({ key: 'W', online: true, vendors, buddies: [] })
  const main = ['claude', 'codex', 'grok'].map(key => ({ key, state: 'not_installed' }))
  assert.ok(!remoteGuideRows(d(main), true).some(r => r.key === 'muse'))
  assert.equal(remoteGuideRows(d([...main, { key: 'muse', state: 'logged_in' }]), true).find(r => r.key === 'muse')?.action, 'open')
})
