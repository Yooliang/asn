// 語音與通話的提示（輸入框旁那一句）是失敗還是一般提示（lib/voice/voice-note.mjs）。
// 提示的字是白話句、沒有分類欄位，分類只靠字樣判斷；分錯的代價：失敗被當一般提示＝少留一行記錄（無聲失敗），
// 一般提示被當失敗＝每次「準備中」都在對話裡洗版。所以拿程式裡真的會出現的句子逐句斷言，字樣規則一改分錯就紅。
// 每一句都先確認它真的還寫在來源檔裡（句子改了、這張表沒跟上也會紅），不是憑空編的。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { voiceNoteTone } from '../../ui/lib/voice/voice-note.mjs'
import { CALL_END_NOTE } from '../../ui/lib/call/call-end.mjs'

const src = f => fs.readFileSync(fileURLToPath(new URL('../../ui/lib/' + f, import.meta.url)), 'utf8')
const CALL = src('call/call-session.mjs'), UI = src('voice/voice-ui.mjs'), INPUT = src('voice/voice-input.mjs'), MIC = src('voice/mic.mjs')

// [來源檔內容, 來源裡的字（模板句取固定的那一段）, 實際會顯示的整句, 該分成什麼]
const TABLE = [
  // ---- 失敗：條上紅邊、同時留一行記錄 ----
  [CALL, '語音辨識還沒準備好，通話已結束。', '語音辨識還沒準備好，通話已結束。', 'fail'],
  [CALL, '這句沒辨識成功：', '這句沒辨識成功：辨識失敗', 'fail'],
  [CALL, '寄不出去：', '寄不出去：失敗', 'fail'],
  [CALL, '念不出來：', '念不出來：播放失敗', 'fail'],
  [CALL, '另一個通話正在進行。', '另一個通話正在進行。', 'fail'],
  [CALL, '語音功能沒有回應，請再試一次。', '語音功能沒有回應，請再試一次。', 'fail'],
  [UI, '通話中，不能同時用語音輸入。', '通話中，不能同時用語音輸入。', 'fail'],
  [UI, '語音輸入進行中，請先結束再通話。', '語音輸入進行中，請先結束再通話。', 'fail'],
  [MIC, '麥克風沒有授權。請到 Windows「設定 > 隱私權與安全性 > 麥克風」允許桌面應用程式使用。', '麥克風沒有授權。請到 Windows「設定 > 隱私權與安全性 > 麥克風」允許桌面應用程式使用。', 'fail'],
  [INPUT, '無法使用麥克風', '無法使用麥克風', 'fail'],
  // ---- 一般提示：只上條、不留記錄 ----
  [UI, '準備中…再按一下取消', '準備中…再按一下取消', 'plain'],
  [INPUT, '準備麥克風…再按一下取消', '準備麥克風…再按一下取消', 'plain'],
  [INPUT, '聆聽中…說完再按一下麥克風（Esc 取消）', '聆聽中…說完再按一下麥克風（Esc 取消）', 'plain'],
  [INPUT, '辨識中…按一下取消（Esc 也可以）', '辨識中…按一下取消（Esc 也可以）', 'plain'],
  [INPUT, '已取消辨識。', '已取消辨識。', 'plain'],
  [CALL, '對方還沒回信，你可以繼續說。', '對方還沒回信，你可以繼續說。', 'plain'],
  [UI, '語音輸入準備好了，按麥克風開始說話。', '語音輸入準備好了，按麥克風開始說話。', 'plain'],
]

test('語音提示分類對照表：真實句子逐句斷言（失敗 10 句、一般 7 句），分錯就紅', () => {
  assert.equal(TABLE.filter(r => r[3] === 'fail').length, 10); assert.equal(TABLE.filter(r => r[3] === 'plain').length, 7)
  for (const [file, inSource, text, want] of TABLE) {
    assert.ok(file.includes(inSource), `來源檔裡找不到這句（句子改了，這張表要跟上）：${inSource}`)
    assert.equal(voiceNoteTone(text), want, `「${text}」應該是 ${want}`)
  }
})

test('通話對方結束的提示（CALL_END_NOTE）是一般提示：這是正常結束，不留記錄；空字串與沒給也是一般', () => {
  assert.equal(CALL_END_NOTE, '對方結束了通話。')
  assert.equal(voiceNoteTone(CALL_END_NOTE), 'plain')
  assert.equal(voiceNoteTone(''), 'plain'); assert.equal(voiceNoteTone(undefined), 'plain'); assert.equal(voiceNoteTone(null), 'plain')
})
