import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PI_ADOPT_ACK, opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { opDialogText } from '../../ui/lib/partner/partner-ops-ui.mjs'

test('#4975 確認框講白：看不到忙不忙會中斷、只帶型號與供應商、其他不帶；確認句同樣寫明', () => {
  const t = opDialogText('handover', 'pi #4001', '家用機', 'pi_adopt')
  const all = t.points.join('\n')
  assert.match(all, /看不到它忙不忙/)
  assert.match(all, /這一輪會直接中斷/)
  assert.match(all, /只有原本啟動時給的型號與供應商會帶過來/)
  for (const lost of ['外掛', '技能', '系統提示', '思考程度', '工具清單', '金鑰', '第一句話與檔案', '信任資料夾的選擇', '環境變數']) assert.ok(all.includes(lost), `沒講到：${lost}`)
  assert.match(PI_ADOPT_ACK, /看不到它忙不忙，正在做的事會被中斷/)
  assert.match(PI_ADOPT_ACK, /只有型號與供應商會帶過來/)
  assert.equal(t.ack, PI_ADOPT_ACK)
  assert.equal(t.danger, true)
})

test('#4975 完成後有參數沒帶過來：畫面只講件數，名稱進記錄', () => {
  const r = { status: 'ok', result: { kind: 'pi_adopt', name: 'pi-專案', kept_terminal: true, dropped_args: ['--api-key', '-e'] } }
  const v = opProgressView(r, { op: 'handover' })
  assert.equal(v.text, '已接手，用同一段對話開了新的 pi「pi-專案」，有 2 個啟動參數沒帶過來')
  assert.doesNotMatch(v.text, /--/)
  assert.match(v.log.join(''), /沒帶過來的參數：--api-key -e/)
  const none = opProgressView({ status: 'ok', result: { kind: 'pi_adopt', name: 'p', dropped_args: [] } }, { op: 'handover' })
  assert.doesNotMatch(none.text, /沒帶過來/)
})
