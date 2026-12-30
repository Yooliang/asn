import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildLaunchRequest, machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { launchModelView, remoteLaunchModelChoice } from '../../ui/lib/launch/remote-launch-models.mjs'
import { modelState } from '../../ui/lib/launch/remote-models.mjs'

const machines = machinesByNode({ machines: [{ node: 'H', launcher: { profiles: [{ id: 'claude' }], cwd_allow: ['D:/x'] }, online: true }] })
const ctx = { machines, loaded: true, signedIn: true, asn: {} }
const codex = (extra = {}) => ({ id: 'H/小寇', partnerId: 'p_00000000000000000002', node: 'H', agent: '小寇', nick: '小寇', engine: 'codex', status: 'online', ...extra })
const load = async on => {
  globalThis.__smokeCodexManage = on
  try { return await import(`../../ui/lib/partner/partner-ops.mjs?codex-manage=${on}`) } finally { if (!on) delete globalThis.__smokeCodexManage }
}
const item = (ops, f, key) => ops.menuItems(f, ctx).find(i => i.key === key)

test('#1917 還沒在真機試過：入口關著時，Codex 每一項都是灰的，離線也不留「喚醒」', async () => {
  const ops = await load(false)
  assert.ok(ops.menuItems(codex(), ctx).every(i => !i.ok && i.reason === ops.REASON.otherEngine))
  assert.equal(ops.WAKE_ENGINES.includes('codex'), false)
  assert.equal(ops.isManageable(codex()), false)
})

test('#1917 入口打開：詳情、改名、關閉按得動，離線能喚醒；做不到的各講各的原因', async () => {
  const ops = await load(true)
  assert.deepEqual(ops.menuItems(codex(), ctx).filter(i => i.ok).map(i => i.key).sort(), ['close', 'handover', 'info', 'new_chat', 'rename'])
  assert.equal(item(ops, codex(), 'interrupt').reason, ops.REASON.notWorking)
  assert.equal(item(ops, codex({ status: 'busy' }), 'interrupt').ok, true)
  assert.match(item(ops, codex(), 'model').reason, /Codex.*切換模型還沒開放/)
  assert.equal(item(ops, codex(), 'resume').reason, ops.REASON.alreadyOnline)
  const off = codex({ status: 'offline' })
  assert.equal(item(ops, off, 'resume').ok, true)
  assert.match(item(ops, off, 'rename').reason, /已離線，要先喚醒才能「改名」/)
  assert.ok(ops.WAKE_ENGINES.includes('codex') && ops.isManageable(codex()))
  assert.deepEqual(ops.buildOpRequest(codex(), 'rename', { newName: ' 新寇 ' }), { node: 'H', op: 'rename', partner_id: 'p_00000000000000000002', new_name: '新寇' })
  assert.match(item(ops, codex({ partnerId: '' }), 'close').reason, /還沒和後台對上號/)
  delete globalThis.__smokeCodexManage
})

test('#1917 詳情多一列思考強度；讀不到就沒有那一列', async () => {
  const { infoRows } = await load(false)
  const rows = r => Object.fromEntries(infoRows(r).map(x => [x.label, x.value]))
  const got = rows({ engine: 'codex', model: 'gpt-6-sol', effort: 'high', cwd: '/w', status: 'idle', opened_by: 'asn' })
  assert.deepEqual([got['模型'], got['思考強度'], got['引擎'], got['工作資料夾']], ['gpt-6-sol', 'high', 'Codex', '/w'])
  assert.equal('思考強度' in rows({ engine: 'codex', model: 'x' }), false)
})

test('#1917 改名的對話框先講清楚：它視窗最下面那行要重開才會換', async () => {
  const { opDialogText } = await import('../../ui/lib/partner/partner-ops-ui.mjs')
  assert.ok(opDialogText('rename', '小寇', '', 'codex').points.some(p => p.includes('下次重開才會換')))
  assert.deepEqual(opDialogText('rename', '小寇', '', 'claude').points, [])
  const fresh = who => opDialogText('new_chat', '小寇', '', who).points.join('\n')
  assert.ok(fresh('codex').includes('前一段對話的紀錄') && !fresh('acp').includes('前一段對話的紀錄'))
})

test('#1917 替別台開 Codex：那台回報 Codex 能選才選得到型號，選的型號會跟著送出去；舊版那台沒回報就沒有，並寫明要更新', async () => {
  const old = { launch_model: true, profiles: [{ id: 'codex', engine: 'codex' }], models: [{ vendor: 'codex', status: 'ok', code: 'ok', partial: true, models: [{ id: 'gpt-6-sol', name: 'Sol' }] }] }
  const row = { id: 'codex', profileId: 'codex' }
  const why = l => { const c = remoteLaunchModelChoice(l, row, 'term'); return [c.show, c.note] }
  assert.deepEqual(why(old), [false, '那台電腦的 ASN 版本較舊，不能選型號，請先更新'])
  assert.deepEqual(why({ ...old, launch_model: undefined }), [false, '那台電腦的 ASN 版本較舊，不能選型號，請先更新'])
  assert.deepEqual(why({ ...old, launch_model_vendors: ['claude', 'gemini'] }), [false, '那台電腦現在不能替這一家選型號，會用它自己的設定'])
  const launcher = { ...old, launch_model_vendors: ['claude', 'codex', 'gemini'] }
  const choice = remoteLaunchModelChoice(launcher, row, 'term')
  assert.deepEqual([choice.show, choice.kind, choice.vendor], [true, 'list', 'codex'])
  const view = launchModelView(choice, modelState(launcher, 'codex', { where: 'remote' }))
  assert.deepEqual(view.models.map(m => m.id), ['gpt-6-sol'])
  assert.equal(view.hint, '清單來自那台的 Codex，預設用的型號可能不在裡面')
  const req = buildLaunchRequest({ node: 'H', name: '小寇', cwd: 'D:/x', first: '', profile: 'codex' }, { run: 'term', row, launcher, model: 'gpt-6-sol' })
  assert.equal(req.model, 'gpt-6-sol')
  assert.equal(remoteLaunchModelChoice({ ...launcher, launch_model: undefined }, row, 'term').show, false)
})
