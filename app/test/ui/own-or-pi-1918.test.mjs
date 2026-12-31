import test from 'node:test'
import assert from 'node:assert/strict'
import { autoRunFor, eitherRow, localLaunchRequest, ownOrPi, vendorCards } from '../../ui/lib/launch/auto-run.mjs'
import { vendorLoginPlan } from '../../ui/lib/launch/vendor-login.mjs'
import { PI_ONLY_CHANNELS, buildLaunchRequest, launchVendorCards, machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { menuItems, partnerEngine } from '../../ui/lib/partner/partner-ops.mjs'

const viaPi = id => ({ id, label: id === 'deepseek' ? 'DeepSeek' : 'MiniMax', viaPiOnly: true, profileId: 'pi', toolId: 'pi', mode: 'window', channels: PI_ONLY_CHANNELS, installed: true })
const pi = (id, models = [{ provider: 'deepseek', model: 'deepseek-chat' }]) => ({ profiles: [{ id: 'pi', label: 'pi', mode: 'window', engine: 'pi' }, ...(id ? [{ id, label: 'DeepSeek', mode: 'background', engine: 'acp' }] : [])], pi_models: models })
const card = (launcher, id = 'deepseek') => launchVendorCards(launcher).find(c => c.id === id)

test('#1918 第 1 列：pi 裝了也登入了這一家，一律經 pi，自己的程式登入了也不換', () => {
  for (const ownLogin of ['in', 'out', 'unknown', undefined]) assert.equal(ownOrPi({ piInstalled: true, piLoggedIn: true, ownInstalled: true, ownLogin }), 'pi')
})

test('#1918 第 2 列：pi 沒登入這一家，自己的程式確定登入了，用自己的', () => {
  for (const piInstalled of [true, false]) assert.equal(ownOrPi({ piInstalled, ownInstalled: true, ownLogin: 'in' }), 'own')
})

test('#1918 第 3 列：沒裝 pi，看不出自己的程式有沒有登入，用自己的', () => {
  for (const ownLogin of ['unknown', undefined, '']) assert.notEqual(ownOrPi({ ownInstalled: true, ownLogin }), 'pi')
  const row = eitherRow({ ...viaPi('deepseek'), installed: false }, { ownInstalled: true })
  const auto = autoRunFor(row, { local: true })
  assert.deepEqual(auto, { run: 'acp', profile: 'deepseek', ok: true, why: '' })
  assert.deepEqual(localLaunchRequest(auto, { name: '小深', cwd: 'D:/work' }), { profile: 'deepseek', name: '小深', cwd: 'D:/work', first_message: '' })
  assert.equal(vendorCards([row])[0].disabled, false)
})

test('#1918 第 4 列：沒裝 pi，自己的程式確定沒登入，不開，標尚未登入並說去哪裡登入', () => {
  const row = eitherRow({ ...viaPi('deepseek'), installed: false }, { ownInstalled: true, ownLogin: 'out' })
  const auto = autoRunFor(row, { local: true })
  assert.equal(auto.ok, false)
  assert.equal(auto.why, '要先登入 DeepSeek，才能開這一家的夥伴。')
  assert.equal(vendorCards([row])[0].badge.kind, 'loggedOut')
})

test('#1918 第 5 列：其他情況照現在經 pi 的樣子', () => {
  assert.equal(ownOrPi({ piInstalled: true, ownInstalled: true, ownLogin: 'unknown' }), 'pi')
  assert.equal(ownOrPi({ piInstalled: true, ownInstalled: true, ownLogin: 'out' }), 'pi')
  assert.equal(ownOrPi({}), 'pi')
  const before = viaPi('deepseek')
  assert.equal(eitherRow(before, { piInstalled: true, ownInstalled: true }), before)
})

test('#1918 自己的程式還沒寫好開新夥伴的那一家，裝了也照舊經 pi', () => {
  const before = viaPi('aegis')
  assert.equal(eitherRow(before, { ownInstalled: true, ownLogin: 'in' }), before)
})

test('#1918 MiniMax 自己的程式：沒有 pi 或 pi 沒登入時用它開；沒登入會說去哪裡登入', () => {
  const row = eitherRow(viaPi('minimax'), { piInstalled: true, ownInstalled: true, ownLogin: 'in' })
  const auto = autoRunFor(row, { local: true })
  assert.deepEqual([auto, row.toolId, vendorCards([row])[0].badge.kind], [{ run: 'acp', profile: 'minimax', ok: true, why: '' }, 'mcode', 'noTerm'])
  const out = eitherRow({ ...viaPi('minimax'), installed: false }, { ownInstalled: true, ownLogin: 'out' })
  assert.equal(autoRunFor(out, { local: true }).why, '要先登入 MiniMax，才能開這一家的夥伴。')
  const there = { profiles: [{ id: 'minimax', label: 'MiniMax Code', mode: 'background', engine: 'acp', login: 'in' }] }
  const far = launchVendorCards(there).filter(c => c.id === 'minimax')
  assert.deepEqual(far.map(c => [c.profileId, c.disabled]), [['minimax', false]])
  assert.equal(buildLaunchRequest({ node: 'PC', name: '小迷', cwd: 'D:/work', first: '', profile: 'minimax' }, { run: autoRunFor(far[0], {}).run, row: far[0], launcher: there }).profile, 'minimax')
})

test('#1918 別台：照那台回報的判斷，一家只出現一列', () => {
  const both = card(pi('deepseek'))
  assert.equal(both.profileId, 'pi')
  assert.equal(launchVendorCards(pi('deepseek')).filter(c => c.id === 'deepseek').length, 1)
  assert.equal(card(pi('')).profileId, 'pi', '舊版沒回報自己的程式，當沒裝')
  const ownOnly = { profiles: [{ id: 'deepseek', label: 'DeepSeek', mode: 'background', engine: 'acp' }] }
  const row = card(ownOnly)
  assert.equal(row.profileId, 'deepseek')
  assert.equal(row.disabled, false)
  assert.equal(launchVendorCards(ownOnly).filter(c => c.id === 'deepseek').length, 1)
  const out = card({ profiles: [{ ...ownOnly.profiles[0], login: 'out' }] })
  assert.deepEqual([out.profileId, out.badge.kind, autoRunFor(out, {}).ok], ['deepseek', 'loggedOut', false], '那台說自己的程式確定沒登入，就不開')
  const run = autoRunFor(row, {}).run
  assert.equal(buildLaunchRequest({ node: 'PC', name: '小深', cwd: 'D:/work', first: '', profile: row.profileId }, { run, row, launcher: ownOnly }).profile, 'deepseek')
})

test('#1918 別台的 pi 讀不到清單：自己的程式確定登入了就用它，不確定就照舊寫原因', () => {
  const far = login => card({ profiles: [{ id: 'pi', label: 'pi', mode: 'window', engine: 'pi' }, { id: 'minimax', label: 'MiniMax Code', mode: 'background', engine: 'acp', login }] }, 'minimax')
  assert.deepEqual([far('in').profileId, far('in').disabled], ['minimax', false])
  assert.deepEqual([far('unknown').profileId, far('unknown').disabled], ['pi', true])
})

test('#1918 自己的程式要登入：這台開它自己的登入，別台寫要打哪個指令', () => {
  const row = eitherRow({ ...viaPi('minimax'), installed: false }, { ownInstalled: true, ownLogin: 'out' })
  const here = vendorLoginPlan(row, { local: true })
  assert.deepEqual([here.tool, here.canOpen], ['mcode', true])
  assert.match(vendorLoginPlan(row, { device: '書房' }).steps.join(' '), /輸入 mcode login/)
  assert.match(vendorLoginPlan({ ...row, id: 'deepseek', label: 'DeepSeek' }, { device: '書房' }).steps.join(' '), /輸入 dsh web --port 0/)
})

test('#1918 用自己的程式開的夥伴，選單跟 Grok 一樣按得動；經 pi 開的照 pi 的', () => {
  const ctx = { machines: machinesByNode({ machines: [{ node: 'H', launcher: { profiles: [{ id: 'claude' }], cwd_allow: ['D:/x'] }, online: true }] }), loaded: true, signedIn: true, asn: {} }
  const partner = (engine, status) => ({ id: 'H/甲', partnerId: 'p_00000000000000000002', node: 'H', agent: '甲', nick: '甲', engine, status })
  const open = (engine, status) => menuItems(partner(engine, status), ctx).filter(i => i.ok).map(i => i.key)
  for (const status of ['online', 'busy', 'stopped', 'offline']) {
    for (const engine of ['deepseek', 'minimax']) assert.deepEqual(open(engine, status), open('grok', status), `${engine} ${status}`)
  }
  assert.ok(['rename', 'close', 'handover'].every(k => open('deepseek', 'online').includes(k)))
  assert.equal(partnerEngine({ ...partner('pi', 'online'), model: 'deepseek/deepseek-chat' }), 'pi')
})
