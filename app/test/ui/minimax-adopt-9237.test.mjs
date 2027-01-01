import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ADOPT_LABEL, buildOpRequest, dialogEngine, isAdoptable, menuItems, opFormError, opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { opDialogText } from '../../ui/lib/partner/partner-ops-ui.mjs'

const ctx = { machines: { H: { online: true, launcher: { profiles: [{ id: 'mcode' }] } } }, loaded: true, signedIn: true }
const proc = (agent, extra = {}) => ({ node: 'H', agent, entryKind: 'process', engine: 'minimax', status: 'online', ...extra })

test('_9237_自己開的 MiniMax 有「接手」，帶不帶（前景）都一樣；背景的、已經是夥伴的沒有', () => {
  for (const name of ['minimax #94', 'minimax #94（前景）']) {
    const f = proc(name)
    assert.equal(dialogEngine(f), 'bg_adopt')
    assert.deepEqual(menuItems(f, ctx).filter(i => i.ok).map(i => [i.key, i.label]), [['handover', ADOPT_LABEL]])
  }
  assert.equal(isAdoptable(proc('minimax #94（背景）')), false)
  assert.equal(isAdoptable(proc('MiniMax-專案', { entryKind: '' })), false)
  assert.equal(dialogEngine(proc('pi · MiniMax #94（前景）', { engine: 'pi' })), 'pi_adopt', 'pi 裡用 MiniMax 的還是走 pi')
})

test('_9237_要勾選確認才送，送出去的跟別家的接手一樣', () => {
  const f = proc('minimax #94')
  const item = menuItems(f, ctx).find(i => i.key === 'handover')
  assert.match(opFormError(f, 'handover', { ack: false }, item), /請先勾選確認：會先關掉終端機那個 MiniMax/)
  assert.equal(opFormError(f, 'handover', { ack: true }, item), '')
  assert.deepEqual(buildOpRequest(f, 'handover', {}), { node: 'H', name: 'minimax #94', op: 'handover' })
})

test('_9237_對話框照實寫：會關掉原本的、變成背景夥伴、分不出來不接、沒開起來有指令', () => {
  const t = opDialogText('handover', 'minimax #94', '家用機', 'bg_adopt')
  assert.equal(t.title, ADOPT_LABEL)
  assert.match(t.lead, /「家用機」上的「minimax #94」的對話嗎？會改成背景夥伴/)
  assert.match(t.ack, /會先關掉終端機那個 MiniMax/)
  assert.equal(opDialogText('handover', 'minimax #94', '', 'bg_adopt').lead, '要讓 ASN 接手「minimax #94」的對話嗎？會改成背景夥伴，接著同一段對話。')
  const all = t.points.join('\n')
  for (const re of [/還沒講話的，先在那段講一句再接手/, /就不會接手，並告訴你原因/, /執行指令不會再停下來問你/, /先關掉終端機那個 MiniMax（終端機留著）/, /等你回答時不會接手/, /「MiniMax-資料夾名」/, /手動接回的指令/]) assert.match(all, re)
  assert.doesNotMatch(all + t.lead + t.ack, /\{\w+\}/)
})

test('_9237_做完說夥伴叫什麼；沒能記住的多說一句', () => {
  const done = remembered => opProgressView({ status: 'ok', result: { kind: 'bg_adopt', name: 'MiniMax-專案', remembered } }, { op: 'handover' }).text
  assert.equal(done(true), '已接手：原本的 MiniMax 已關閉，背景夥伴「MiniMax-專案」接著同一段對話，寄信給它就能繼續')
  assert.match(done(false), /寄信給它就能繼續；但沒能記住它，重開 ASN 後它不會回來/)
})

test('_9237_沒開起來時，接回的指令再長也整行看得到', () => {
  const manual = `cd '/home/me/${'很長的資料夾'.repeat(25)}'; mcode --session mvs_4e52aa9c24e94a0dac05feab4a003243`
  const { text } = opProgressView({ status: 'failed', detail: `原本的 MiniMax 已關閉，新的沒開起來。對話還在，可以手動接回：${manual}（原因：載入那段對話失敗）` }, { op: 'handover' })
  assert.ok(manual.length > 200 && text.includes(manual), text)
})
