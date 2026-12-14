import test from 'node:test'
import assert from 'node:assert/strict'
import { deferredLines, evaluate, parseChecklist } from '../../../ci/pr-checklist.mjs'

const MERGED_BODIES = [
  '- 基準 `transport-direct-baseline.json` 6 處降為 3 處（只減不增）；剩 buddy-menu、list.html 的 partner-op-dialog `:api`、list.js 各 1，留給下一張 PR-D2。',
  '- 還沒做：點提示或其他地方的「打開通知」在窄版仍會開舊的右邊通知窗格。`goNotice` 與各開啟入口的去處留給下一張。',
  '- 第 4 格的冒煙探測（窄版 360 寬進篇目、進單篇、返回兩層）另開下一張小 PR，避免這張超過 10 檔。',
  '單篇的分頁名仍是整篇標題、長標題會在右緣被切：固定叫「使用指引」要多改 narrow-settings.mjs，這張會到 11 檔，所以不做，留給後續小張處理。',
  '沒搬、留給後續：chat.js 的 agentApi、partner-op-dialog 的 `api="transport"`。',
  '- 部分格子是用假資料與固定步驟組出來的，目錄頁用「示意」小標標出（其餘「硬湊」標記之後再補）。',
  '這是第一批。留到下一張：畫面上會顯示的假資料名稱（夥伴名、群組代號、店名人名）。',
]

const ORDINARY = [
  '手勢的數字（邊緣 24px 留給系統返回、水平要明顯大於垂直 2 倍）全在這裡。',
  '畫面講固定句子「暫時無法確認這台電腦上的 Claude Code，請稍後再試」。',
  '寫成功才清計數，補行那次也失敗就連它留到下次。',
  '這裡明列兩種：之後再多一種現況，編譯會逼著回來決定。',
  '不是復發：這是 3c 分批做的下一張，補窄版還沒接上的入口。',
]

const body = (note, tail = '\n## 復發單號\n（沒有）\n', less = '無') => `## 說明
${note}

## 必填檢查
- [x] **手機和電腦一起改了嗎？** 說明：兩邊共用同一個元件，手機和電腦一起改了
- [x] **測試用的是真資料或真路徑嗎？** 說明：用真資料庫裡實際存的啟動設定當輸入
- [x] **有「舊程式會紅」的回歸測試嗎？** 測試名稱：launcher-term-rows.test.mjs 的「真資料」那條，還原驗證會紅
- [x] **有新增的共用東西嗎？** 說明：無
- [x] **這張少做了什麼？** 說明：${less}
${tail}`
const run = b => evaluate({ title: 'x', body: b, headRef: 'fix/x', labels: [], files: ['app/ui/pages/list/list.js'] })

test('#3247_主線併過的延後寫法沒帶單號_每一句都紅', () => {
  for (const s of MERGED_BODIES) {
    const r = run(body(s))
    assert.equal(r.pass, false, s)
    assert.ok(r.errors.some(e => e.includes('寫了延後但沒帶單號')), s)
  }
})

test('#3247_同一行帶了單號_通過', () => {
  for (const s of MERGED_BODIES) assert.equal(run(body(`${s}（#3300）`)).pass, true, s)
})

test('#3247_一般敘述不算延後', () => {
  for (const s of ORDINARY) assert.deepEqual(deferredLines(s), [], s)
})

test('#3247_用「」或反引號引用說法、寫在註解裡的_不算', () => {
  assert.deepEqual(deferredLines('擋「留給下一張」「之後再補」這類寫法'), [])
  assert.deepEqual(deferredLines('正規式含 `先不做` 與 `未實作`'), [])
  assert.deepEqual(deferredLines('<!-- 這張先不做 -->'), [])
})

test('#3247_少做那一項是最後一段_隔一個空行的結尾文字不算少做項目', () => {
  const b = body('改了設定頁。', '\n🤖 Generated with Claude Code\n\nhttps://example.invalid/session\n')
  assert.equal(parseChecklist(b).find(i => i.id === 'less').desc, '無')
  assert.equal(run(b).pass, true)
})

test('#3247_少做項目隔空行接著列的清單與縮排行照算', () => {
  const listed = body('改了設定頁。', '\n- 手機版還沒接\n', '手機版以外另有（#3300）')
  assert.equal(run(listed).pass, false)
  const first = body('改了設定頁。', '\n手機版還沒接（#3300）\n', '')
  assert.equal(run(first).pass, true)
})
