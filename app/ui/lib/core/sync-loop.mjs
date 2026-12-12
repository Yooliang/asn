// 帳號層同步控制器的「啟動／停止」與共用狀態（#2479 清債）：device-sync.mjs（設備順序）與 pins-sync.mjs（對話釘選）原本各抄一份 start／stop。
// 狀態放在回傳的 st 裡（不是各自的區域變數），控制器自己的函式（排推送、推送、拉取）也讀寫同一份：
//   st.stopped：停止後所有排程與動作都略過；st.timer：排隊中的那一次推送（由控制器自己排、自己清）；st.poll：定時拉取的計時器。
// pull：啟動時馬上跑一次（不等它跑完）、之後每 everyMs 再跑一次（每一輪都是先跑 pull、再排下一輪）。
// schedule／clear 可注入（測試用）。
export function createSyncLoop({ schedule, clear, everyMs, pull, shown = null, onVisible = () => {} }) {
  const st = { stopped: false, timer: null, poll: null }
  let missed = false
  async function tick() {
    if (!shown) { void pull(); return }
    missed = false
    const on = await shown()
    if (st.stopped) return
    if (!on) { missed = true; return }
    void pull()
  }
  onVisible(async () => {
    if (!shown || !missed || st.stopped) return
    const on = await shown()
    if (st.stopped || !missed || !on) return
    missed = false
    void pull()
  })
  function start() {
    st.stopped = false
    void pull()
    st.poll = schedule(function again() { void tick(); st.poll = schedule(again, everyMs) }, everyMs)
  }
  function stop() { st.stopped = true; missed = false; if (st.timer) clear(st.timer); if (st.poll) clear(st.poll); st.timer = st.poll = null }
  return { st, start, stop }
}
