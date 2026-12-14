// 冒煙探測的詢問到期時間要在頁面裡輪到時才算。0.3.9 發版建置整套不分段跑，約 11 分鐘才輪到 m-askbox-arm，
// 開跑時算好的「現在加 10 分鐘」已經過期，三個平台都紅；主線分四段跑所以看不出來。
import test from 'node:test'
import assert from 'node:assert/strict'
import { askBoxProbeSource } from '../smoke/probes/askBox.mjs'

test('選項框的延遲啟用探測：到期時間不在載入時寫死', () => {
  const src = askBoxProbeSource('arm')
  const line = src.split('\n').find(l => l.includes('const base ='))
  assert.ok(line, '找不到組詢問的那一行')
  // 最後一個 expires_at 才算數（展開在前、覆蓋在後），必須是頁面裡現算的
  assert.match(line, /expires_at: new Date\(Date\.now\(\) \+ \d+\)\.toISOString\(\) \};$/)
})
