import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { PartnerOpDialog, tasksPoint } from '../../ui/lib/partner/partner-ops-ui.mjs'

const friend = engine => ({ id: 'H/小甲', node: 'H', agent: '小甲', nick: '小甲', status: 'busy', engine, device: '家用機', partnerId: 'p1' })
const said = (engine, op, psm) => {
  const m = mountComponent(PartnerOpDialog, { friend: { ...friend(engine), psm }, op, api: {} })
  try { return [...m.document.querySelectorAll('.model-points li')].map(li => li.textContent.trim()) } finally { m.unmount() }
}
const LINE = '還有 2 件背景工作在跑，沒做完的會一起停掉'

test('#1918 還有背景工作在跑，會讓它結束的操作先說一句，寫在第一行', () => {
  for (const [engine, ops] of [['claude', ['close', 'handover']], ['grok', ['close', 'restart', 'handover', 'new_chat', 'rename']], ['pi', ['close']]]) {
    for (const op of ops) {
      assert.deepEqual(said(engine, op, 'D:/g/x・背景工作 2 件'), [LINE, ...said(engine, op, 'D:/g/x')], `${engine} ${op}`)
    }
  }
})

test('#1918 沒有在跑、只有閒置的、不會讓它結束的操作：不多說', () => {
  for (const [engine, op, psm] of [
    ['claude', 'close', 'D:/g/x'], ['claude', 'close', '背景工作 0 件・閒置 3 件'], ['claude', 'close', undefined],
    ['claude', 'rename', '背景工作 2 件'], ['pi', 'rename', '背景工作 2 件'], ['grok', 'interrupt', '背景工作 2 件'],
  ]) assert.ok(!said(engine, op, psm).some(x => x.includes('背景工作')), `${engine} ${op} ${psm}`)
})

test('#1918 接手和接進收發室不會關掉原本那個，不多說；接手 pi 會關，要說', () => {
  assert.equal(tasksPoint('handover', 'adopt', '背景工作 2 件'), '')
  assert.equal(tasksPoint('handover', 'self_pull', '背景工作 2 件'), '')
  assert.equal(tasksPoint('handover', 'pi_adopt', '背景工作 2 件'), LINE)
})
