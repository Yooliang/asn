import test from 'node:test'
import assert from 'node:assert/strict'
import { noticePage } from '../helpers/notice-page-rig.mjs'
import { PID } from '../fake-relay.mjs'

const plain = name => ({ name, status: 'idle', cwd_label: 'x', partner_id: null })
const numbered = name => ({ ...plain(name), partner_id: PID('W', name) })
const device = (id, agents, offline = []) => ({ id, name: `${id}機`, agents, offline_agents: offline })

async function open() {
  const p = await noticePage({ notices: [], unread: 0, width: 1200 })
  await p.click(p.page.doc.querySelector('.ttab-notice'))
  const titles = () => p.all('.ln-unnumbered .ln-title').map(e => e.textContent)
  const list = async (...members) => {
    p.page.answer({ relay_list: { members } })
    await p.core.refreshRoster()
    await p.settle()
    return titles()
  }
  const close = async () => { await p.click(p.byText('.ln-unnumbered button', '關掉')); return titles() }
  return { list, close }
}

test('#9246 按了「關掉」的那一批：電腦斷線、名單讀回空的再回來都不再提醒；拿到編號後又沒有、或多了新的才提醒', async () => {
  const { list, close } = await open()
  const away = [{ ...plain('甲'), online: false }, { ...plain('乙'), online: false }]
  const both = device('W', [plain('甲'), plain('乙')])

  assert.deepEqual(await list(both), ['有 2 位夥伴暫時不在名單上'])
  assert.deepEqual(await close(), [])
  assert.deepEqual(await list(device('W', [], away)), [])
  assert.deepEqual(await list(both), [], '那台斷線再回來，同一批不再提醒')
  assert.deepEqual(await list(), [])
  assert.deepEqual(await list(both), [], '名單有一次讀回空的，同一批不再提醒')

  assert.deepEqual(await list(device('W', [], away), device('V', [plain('丙')])), ['有 1 位夥伴暫時不在名單上'], '別台多一位新的：照舊提醒')
  assert.deepEqual(await close(), [])
  assert.deepEqual(await list(both, device('V', [plain('丙')])), [], '斷線期間關掉另一則，先前關掉的那一批也還記得')

  assert.deepEqual(await list(device('W', [], [{ ...numbered('甲'), online: false }, away[1]])), [])
  assert.deepEqual(await list(both), [], '離線那一列帶著編號，還不算修好')
  assert.deepEqual(await list(device('W', [numbered('甲'), plain('乙')])), [])
  assert.deepEqual(await list(both), ['有 2 位夥伴暫時不在名單上'], '甲帶著編號上線過，之後又沒有編號：照舊再提醒')
  assert.deepEqual(await close(), [])
  assert.deepEqual(await list(device('W', [plain('甲'), plain('乙'), numbered('甲')])), [], '同名的另一位有編號，沒編號的那位還在，不算修好')
  assert.deepEqual(await list(both), [])
})
