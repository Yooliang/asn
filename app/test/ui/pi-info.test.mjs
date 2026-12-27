import test from 'node:test'
import assert from 'node:assert/strict'
import { infoRows, menuItems } from '../../ui/lib/partner/partner-ops.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'

const machines = machinesByNode({ machines: [{ node: 'H', launcher: { profiles: [{ id: 'pi' }], cwd_allow: ['D:/x'] }, online: true }] })
const ctx = { machines, loaded: true, signedIn: true, asn: {} }
const pi = (over = {}) => ({ id: 'H/小丙', partnerId: 'p_00000000000000000003', node: 'H', agent: '小丙', nick: '小丙', engine: 'pi', status: 'idle', ...over })
const info = friend => menuItems(friend, ctx).find(i => i.key === 'info')

test('pi 視窗：在線看得到詳情，離線說明原因', () => {
  assert.deepEqual([info(pi()).ok, info(pi()).reason], [true, ''])
  assert.deepEqual([info(pi({ status: 'offline' })).ok, info(pi({ status: 'offline' })).reason], [false, '這個 pi 視窗已離線，現在不能「詳情」'])
})

test('pi 的詳情：型號、資料夾、開啟時間、用量各一列；電腦上 Claude 外掛的狀態不能寫成 pi 的', () => {
  const result = { pid: 4001, engine: 'pi', model: 'minimax/MiniMax-M3.1-Flash', cwd: 'D:/g/x', started_at: 1_793_000_000_000, status: 'busy', opened_by: 'user', shell_chain: ['powershell.exe', 'node.exe'], mod_installed: true, context: { used: 50_000, limit: 200_000, percent: 25 } }
  const rows = Object.fromEntries(infoRows(result, pi({ deviceMod: { state: 'installed', version: '1.2.3' }, modLoaded: true })).map(r => [r.label, r.value]))
  assert.equal(rows['模型'], 'minimax/MiniMax-M3.1-Flash')
  assert.equal(rows['工作資料夾'], 'D:/g/x')
  assert.equal(rows['ASN 外掛'], '已安裝')
  assert.ok(rows['開啟時間'] && /25/.test(rows['上下文用量']))
  assert.ok(!('Claude 外掛' in rows))
})
