// 手機版「等使用者回答麥克風權限」（#2479 清債）：通話（mobile-call.mjs）與語音輸入（mobile-dictation.mjs）原本各抄一份 permWait／waitPermission。
// wait()：向外殼要麥克風權限（native.requestMic()），等外殼回報 perm 事件；等太久（timeoutMs）當作沒給。回 Promise<boolean>。
// answer(granted)：外殼的 perm 事件送來、或收尾時（end／finish）用 answer(false) 放棄等待；沒在等的時候什麼都不做。
// setTimer／clearTimer 由呼叫端傳入（跟控制器其他計時一樣可注入）；native 在呼叫 wait 時才取 requestMic。
export function createMicPermission({ native, setTimer, clearTimer, timeoutMs }) {
  let waiting = null
  const wait = () => new Promise(resolve => {
    const timer = setTimer(() => { waiting = null; resolve(false) }, timeoutMs)
    waiting = ok => { clearTimer(timer); waiting = null; resolve(ok) }
    try { native.requestMic() } catch { waiting?.(false) }
  })
  const answer = granted => { if (waiting) waiting(granted) }
  return { wait, answer }
}
