import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MODEL_CATALOG, rowsOffered } from '../../ui/lib/launch/model-catalog.mjs'
import { autoRunFor, loggedOutFromCli, vendorCards } from '../../ui/lib/launch/auto-run.mjs'
import { vendorLoginPlan } from '../../ui/lib/launch/vendor-login.mjs'
import { launchVendorCards, machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { speakerStates } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { defaultPartnerName, pendingFriend } from '../../ui/lib/partner/partner.mjs'
import { engineForProfile } from '../../ui/lib/partner/partner-launch-ui.mjs'
import { infoRows, menuItems } from '../../ui/lib/partner/partner-ops.mjs'
import { loginNote } from '../../ui/lib/call/head-tone.mjs'

const local = { id: 'H/小繆', partnerId: 'p_00000000000000000002', node: 'H', engine: 'muse-code', agent: '小繆', nick: '小繆', device: '工作機', status: 'online' }
const muse = MODEL_CATALOG.find(m => m.id === 'muse')
const card = profiles => launchVendorCards({ enabled: true, profiles }).find(c => c.id === 'muse')

test('#3410 入口沒開的電腦不報 Muse：這台和別台的開新夥伴都不列它，其他家照列', () => {
  assert.deepEqual(MODEL_CATALOG.filter(m => !rowsOffered(() => false).includes(m)), [muse])
  assert.deepEqual(rowsOffered(m => m.id === 'muse'), MODEL_CATALOG)
  assert.equal(card([{ id: 'claude', mode: 'term' }]), undefined)
  assert.ok(launchVendorCards({ enabled: true, profiles: [] }).some(c => c.id === 'gemini'))
})

test('#3410 別台報了 Muse：可以選，開在背景', () => {
  const there = card([{ id: 'muse', label: 'Muse Code', mode: 'background', engine: 'acp' }])
  assert.deepEqual([there.label, there.profileId, there.disabled], ['Muse Code', 'muse', false])
  const auto = autoRunFor({ ...muse, installed: true }, { local: true })
  assert.deepEqual([auto.run, auto.profile, auto.ok], ['acp', 'muse', true])
})

test('#3410 開的時候：預設名字是 Muse，開好之前的那一列也認得是它', () => {
  assert.match(defaultPartnerName([], 'muse'), /^Muse/)
  assert.equal(pendingFriend({ node: 'H', device: '工作機', name: '小繆', profileId: 'muse', mode: 'background', t0: 1 }).engine, 'muse-code')
  assert.equal(engineForProfile('muse'), 'muse-code')
})

test('#3410 夥伴選單：改名、關閉、換班、詳情按得動；詳情寫 Muse，不露出內部的引擎名', () => {
  const machines = machinesByNode({ machines: [{ node: 'H', launcher: { profiles: [{ id: 'claude' }, { id: 'muse' }], cwd_allow: ['D:/x'] }, online: true }] })
  const items = menuItems(local, { machines, loaded: true, signedIn: true, asn: {} })
  for (const key of ['rename', 'close', 'handover', 'info']) assert.equal(items.find(i => i.key === key)?.ok, true, key)
  for (const engine of ['muse-code', 'muse']) assert.deepEqual(infoRows({ engine }).filter(r => r.label === '引擎'), [{ label: '引擎', value: 'Muse' }])
})

test('#3410 群組頭像：電腦上的 Muse 用 Muse 的圖', () => {
  assert.equal(speakerStates([{ key: 'H~a', kind: 'ai', member: '~a', engine: 'muse-code' }])['H~a']?.vendor, 'muse')
})

test('#3410 要重新登入：講出指令和要用哪個帳號；別家和雲端的 Muse 不會這樣說', () => {
  assert.match(loginNote(local), /「工作機」.*muse login.*Meta 帳號.*再寄一次信/)
  assert.doesNotMatch(loginNote({ ...local, engine: 'grok', agent: 'muse審稿' }), /muse login/)
  assert.ok(vendorLoginPlan({ id: 'muse', label: 'Muse Code' }, { device: '工作機' }).steps.some(s => s.includes('muse login')))
})

test('#3410 這台的 Muse Code 說沒登入：寫尚未登入、不能直接開；查不到的不說成沒登入', () => {
  const row = { ...muse, installed: true }
  const tag = login => vendorCards([row], { loggedOut: loggedOutFromCli({ muse: { login } }) })[0]
  assert.deepEqual([tag('out').badge.kind, tag('out').disabled], ['loggedOut', true])
  for (const login of ['in', 'unknown', undefined]) assert.equal(tag(login).disabled, false, String(login))
  assert.deepEqual(vendorLoginPlan(row, { local: true }).tool, 'muse')
})
