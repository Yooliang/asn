// 走查的假資料不能在「載入檔案時」就把到期時間算死（asn#2981）：整套走查要跑幾十分鐘，輪到那個情境時已經過期，畫面照規定不出框。
// 做法：載入走查模組時把時鐘換成一個很遠的假時間，載完換回來；之後組出來的探測原始碼和假後台表裡，
// 如果還看得到「假時間之後一小時內」的時間，就是載入時算死、一小時內會過期的值。
import { test } from 'node:test'
import assert from 'node:assert/strict'

const LOADED_AT = Date.parse('2100-01-01T00:00:00Z')
const HORIZON_MS = 3_600_000

const Real = globalThis.Date
globalThis.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(LOADED_AT) } static now() { return LOADED_AT } }
let lib
try { lib = await import('../smoke/smoke-lib.mjs') } finally { globalThis.Date = Real }
const { SCENARIOS, SMOKE_NOW, probeSource, smokeNowFrom, tableFor } = lib

// 文字裡所有「載入時間之後一小時內」的時間：ISO 字串、秒、毫秒
const expiring = text => {
  const iso = [...text.matchAll(/\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)/g)].map(m => [m[0], Real.parse(m[0])])
  const num = [...text.matchAll(/\b4102\d{6}(?:\d{3})?\b/g)].map(m => [m[0], m[0].length > 10 ? Number(m[0]) : Number(m[0]) * 1000])
  return [...iso, ...num].filter(([, ms]) => ms > LOADED_AT && ms <= LOADED_AT + HORIZON_MS).map(([raw]) => raw)
}

test('抓得到三種寫法，過去的時間與幾小時後的不算', () => {
  assert.deepEqual(expiring('"a":"2100-01-01T00:10:00.000Z","b":4102445400,"c":4102445400000'), ['2100-01-01T00:10:00.000Z', '4102445400', '4102445400000'])
  assert.deepEqual(expiring('"a":"2099-12-31T23:50:00.000Z","b":"2100-01-01T03:00:00.000Z","c":4102444200'), [])
})

test('探測原始碼與假後台表裡沒有載入時就算死、一小時內到期的時間', () => {
  assert.equal(SMOKE_NOW, smokeNowFrom(LOADED_AT),'走查模組要在假時間下載入，這個檢查才有意義')
  assert.ok(SCENARIOS.length > 100, `情境表要讀得到（現在 ${SCENARIOS.length} 個）`)
  const bad = SCENARIOS.flatMap(sc => {
    const text = (sc.probe ? probeSource(sc.probe) : '') + JSON.stringify(tableFor(sc))
    return expiring(text).map(raw => `${sc.name}：${raw}`)
  })
  assert.deepEqual(bad, [])
})
