// 對話底部用量列（#2708）接進 ChatPane：把這位夥伴的用量整理成畫面資料、管校準數字與重新起算的進行狀態、每分鐘重算一次「資料是否太舊」。
// 畫面元件與整理規則在 lib/usage/；這裡只接線。電腦與手機同一份，手機另外把「按一下」交給外面升起抽屜（emit 'usage-open'）。
// 重新起算（#2731）：就地確認的狀態機在 lib/usage/usage-since.mjs；成功後本機先把這位夥伴的起算點蓋上去（立刻從 0 起），後台下一輪名單帶回新起算點就換成後台那份。
import { mergeLocalUsage, usageView } from '../../usage/usage-model.mjs'
import { runRecalc } from '../../usage/usage-recalc.mjs'
import { createSinceFlow, runSince } from '../../usage/usage-since.mjs'
import { showResult } from '../../core/ui-kit.mjs'

export const USAGE_TICK_MS = 60_000   // 多久重看一次「資料太舊」（太舊的算法用後台給的距今秒數，這裡只是讓畫面跟著更新）

export function usePaneUsage({ props, isRoom, isNotice }) {
  const { ref, computed, watch, onMounted, onBeforeUnmount } = globalThis.Vue
  const calcMap = ref({})                 // { [夥伴代號 或 friend.id]: { running, error } }：這個畫面自己按下去的校準數字狀態
  const sinceMap = ref({})                // { [夥伴代號 或 friend.id]: { fail, offline } }：重新起算失敗的白話句、連不上
  const sinceOver = ref({})               // { [夥伴代號 或 friend.id]: { base, at } }：剛起算成功、後台名單還沒帶回來之前，畫面先用的新起算點（base＝按下去時名單上的起算時間）
  const tick = ref(0)
  const sinceTick = ref(0)                // 確認／起算中的狀態變了（狀態機不是響應式的，用這個通知重畫）
  const localUsage = ref(null)            // 本機夥伴：usage_get／usage_recalc 回的數字，蓋過後台同步來的
  let timer = null   // 計時器只在畫面真的掛上之後才開（伺服端渲染不會掛上，也不會卸載，開了就關不掉、測試行程結束不了）
  const flow = createSinceFlow({ onChange: () => { sinceTick.value++ } })
  onBeforeUnmount(() => { if (timer) clearInterval(timer); timer = null; flow.dispose() })   // 確認的 3 秒計時器也在這裡清掉
  const keyOf = () => props.friend?.partnerId || props.friend?.id || ''
  // 校準數字只算夥伴所在的那台電腦；沒給本機節點代號（手機）一律不算本機
  const isLocal = computed(() => !!props.selfNode && props.friend?.node === props.selfNode)
  const localGet = () => (isLocal.value && typeof props.usageApi?.usageGet === 'function' && props.friend?.partnerId ? props.usageApi.usageGet : null)
  let logged = ''   // 記過的「夥伴＋原因」：關掉的夥伴每分鐘都讀不到，同一件事只記一次（#3015）
  async function loadLocal() {
    const get = localGet(), pid = props.friend?.partnerId
    if (!get) { localUsage.value = null; return }
    try { const r = await get(pid); logged = ''; if (pid === props.friend?.partnerId) localUsage.value = r ?? null }
    catch (e) {   // 讀不到就沿用後台那份，不上畫面
      if (pid === props.friend?.partnerId) localUsage.value = null
      const why = typeof e === 'string' ? e : e?.message ?? String(e)
      if (logged !== `${pid}\n${why}`) console.info('[ASN] [用量] 讀本機用量失敗：', why)
      logged = `${pid}\n${why}`
    }
  }
  onMounted(() => { timer = setInterval(() => { tick.value++; void loadLocal() }, USAGE_TICK_MS); void loadLocal() })
  // 逐項比對值：名單每同步一次夥伴物件就整個換新，寫成「回一個陣列的函式」會每次都當成換了夥伴（#3015）
  watch([() => props.friend?.partnerId, isLocal, () => props.usageApi], () => { localUsage.value = null; void loadLocal() })
  // 換夥伴：確認狀態歸零（不能把對上一位的確認帶給下一位）；名單換了新一輪（後台連得上）：連不上的標記解除
  watch(() => keyOf(), () => flow.resetConfirm())
  watch(() => props.friend?.usage, () => { const k = keyOf(), cur = sinceMap.value[k]; if (cur?.offline) sinceMap.value = { ...sinceMap.value, [k]: { ...cur, offline: false } } })
  // 剛起算成功、後台名單還沒換成新起算點：先用本機知道的（起算後 0）；名單上的起算時間一變就以後台為準
  const withOver = usage => {
    const o = sinceOver.value[keyOf()]
    return o && usage && (usage.sinceAt ?? null) === o.base ? { ...usage, sinceAt: o.at, sinceTotal: 0 } : usage
  }
  const usageV = computed(() => {
    void tick.value; void sinceTick.value
    const k = keyOf(), mark = sinceMap.value[k]
    const merged = props.friend && isLocal.value ? mergeLocalUsage(props.friend.usage, localUsage.value) : props.friend?.usage
    const friend = props.friend ? { ...props.friend, usage: withOver(merged) } : props.friend
    const account = typeof props.usageAccount === 'function' ? props.usageAccount(friend) : null   // 查帳號用合併後的夥伴（本機旗標在 usage.customConfig）
    const since = { phase: flow.stateFor(k), offline: mark?.offline === true, failText: mark?.fail ?? '' }
    return usageView(friend, { local: calcMap.value[k] ?? null, account, isLocal: isLocal.value, compactLimit: isLocal.value ? props.compactLimit : null, since, now: Date.now() })
  })
  // 用量列只給一對一的夥伴；群組與通知對話沒有。手機關掉開關（usageBar=false）就整條不顯示
  const usageShown = computed(() => props.usageBar !== false && !!props.friend && !isRoom.value && !isNotice.value)
  async function usageRecalc() {
    const k = keyOf(), cur = calcMap.value[k]
    if (!k || cur?.running || usageV.value.recalc?.disabled) return
    calcMap.value = { ...calcMap.value, [k]: { running: true, error: '' } }
    const api = props.usageApi || props.agentApi
    const r = await runRecalc({ api, partnerId: props.friend?.partnerId || '' })
    if (r.ok && r.usage) localUsage.value = r.usage
    calcMap.value = { ...calcMap.value, [k]: { running: false, error: r.ok ? '' : r.error } }
    if (!r.ok) showResult('fail', r.error, { at: 'chat' })   // 失敗走共用的結果提示（位置 D，6 秒起）；條上的數字照舊，手機抽屜裡另留同一句
    if (r.ok && !r.usage) await loadLocal()
  }
  const sinceApi = () => [props.usageApi, props.agentApi].find(a => typeof a?.partnerUsageSince === 'function') ?? null   // 電腦＝transport、手機＝抽屜用的那組；兩邊都沒有就說要先更新
  const setMark = (k, mark) => { sinceMap.value = { ...sinceMap.value, [k]: mark } }
  function applySince(k, base, r) {
    if (r.ok) {
      sinceOver.value = { ...sinceOver.value, [k]: { base, at: r.sinceAt } }
      setMark(k, { fail: '', offline: false })
      showResult('ok', r.text, { at: 'chat' })   // 綠邊 4 秒；數字立刻從 0 起（上面的 sinceOver）
    } else if (r.kind === 'offline') setMark(k, { fail: '', offline: true })   // 連不上：鈕灰、說明在停住提示（電腦）或鈕上方（手機）；不另跳提示
    else { setMark(k, { fail: r.text, offline: false }); showResult('fail', r.text, { at: 'chat' }) }   // 失敗：紅邊 6 秒起；條不變高、數字保留舊的，手機抽屜鈕上方留同一句
  }
  async function usageSince() {
    const k = keyOf(), friend = props.friend
    if (!k || !friend || usageV.value.since?.btn.disabled) return
    if (flow.stateFor(k) === 'idle') setMark(k, { fail: '', offline: false })   // 新的一次嘗試：舊的失敗句拿掉
    const base = friend.usage?.sinceAt ?? null
    const r = await flow.press(k, () => runSince({ api: sinceApi(), friend }))
    if (r) applySince(k, base, r)
  }
  const usageSinceReset = () => flow.resetConfirm()   // 手機關抽屜時叫：確認狀態歸零
  return { usageV, usageShown, usageRecalc, usageSince, usageSinceReset }
}
