// 測試用的假時鐘（#2744）：讓「等一段時間」的邏輯不用真的睡。
//   now()    現在的假時間（毫秒，從 0 起）
//   nap(ms)  取代睡眠：只把假時間往前推 ms（沒有真的等）
//   jump(ms) 模擬「時間被別人偷走」：測試行程或整台機器停頓了 ms，假時間跟著走，但沒有人呼叫 nap
export const makeFakeClock = () => {
  let t = 0
  const jump = ms => { t += ms }
  return { now: () => t, nap: async ms => { jump(ms) }, jump }
}
