// 瀏覽記錄的「退完才做下一步」等待閘（#3181 4a）：history.back／go 是非同步的，要等 popstate 回來才算退完，
// 退完之後要接著做的事、與等這一步結束的人，都放在這裡，手機的分頁導覽（lib/mobile/mobile-nav.mjs）與電腦窄版的返回共用同一份。
// 不碰 DOM、不認識任何一頁的狀態：history 由呼叫端給（node 測試用假的），接著要做的事（then）長什麼樣由呼叫端定。
// 規則：
//   - 先記下 then 再退記錄：測試用的假記錄與某些環境會同步回 popstate，晚記就收不到。
//   - popstate 回來時呼叫端用 pending() 看在等什麼、做完用 take() 取走，最後叫 settle() 放行等待的人。
//   - 退到的還不是要的那一筆、要再退一次時，不要 take()：留著 pending，settle() 也不會放行（還沒退完）。
//   - busy()＝有事在等；導覽忙的時候別的導覽、收浮層都不能再退一次。
export function createHistoryGate(history) {
  // 退掉記錄後要接著做的事（由呼叫端定義），沒有在等就是 null
  let pending = null
  // 等導覽結束的人（whenSettled）：pending 清空之後才叫
  let waiters = []
  const pendingNow = () => pending
  const busy = () => !!pending
  // 只記下要等的事，退記錄由別人動手（例如底部抽屜自己會收）
  const wait = then => { pending = then }
  // 記下要等的事，再退一筆
  const back = then => { pending = then; history.back() }
  const backOnce = () => { if (pending) return false; pending = { once: true }; history.back(); return true }
  // 記下要等的事，再一次退 delta 筆（delta 是負數，同 history.go）
  const go = (then, delta) => { pending = then; history.go(delta) }
  // 取走在等的事並清空（沒有就回 null）
  const take = () => { const then = pending; pending = null; return then }
  // 放行等待的人；還有事在等（沒退完）就不放
  const settle = () => { if (pending) return; const w = waiters; waiters = []; for (const f of w) f() }
  // 沒有事在等就馬上完成，有就等到 settle() 放行
  const whenSettled = () => (pending ? new Promise(r => waiters.push(r)) : Promise.resolve())
  return { pending: pendingNow, busy, wait, back, backOnce, go, take, settle, whenSettled }
}
