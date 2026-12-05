// 對話底部用量列（#2708）接進 ChatPane：把這位夥伴的用量整理成畫面資料、管重新計算的進行狀態、每分鐘重算一次「資料是否太舊」。
// 畫面元件與整理規則在 lib/usage/；這裡只接線。電腦與手機同一份，手機另外把「按一下」交給外面升起抽屜（emit 'usage-open'）。
import { mergeLocalUsage, usageView } from '../../usage/usage-model.mjs'
import { runRecalc } from '../../usage/usage-recalc.mjs'
import { showResult } from '../../core/ui-kit.mjs'

export const USAGE_TICK_MS = 60_000   // 多久重看一次「資料太舊」（太舊的算法用後台給的距今秒數，這裡只是讓畫面跟著更新）

export function usePaneUsage({ props, isRoom, isNotice }) {
  const { ref, computed, watch, onMounted, onBeforeUnmount } = globalThis.Vue
  const calcMap = ref({})                 // { [夥伴代號 或 friend.id]: { running, error } }：這個畫面自己按下去的重新計算狀態
  const tick = ref(0)
  const localUsage = ref(null)            // 本機夥伴：usage_get／usage_recalc 回的數字，蓋過後台同步來的
  let timer = null   // 計時器只在畫面真的掛上之後才開（伺服端渲染不會掛上，也不會卸載，開了就關不掉、測試行程結束不了）
  onBeforeUnmount(() => { if (timer) clearInterval(timer); timer = null })
  const keyOf = () => props.friend?.partnerId || props.friend?.id || ''
  // 重新計算只算夥伴所在的那台電腦；沒給本機節點代號（手機）一律不算本機
  const isLocal = computed(() => !!props.selfNode && props.friend?.node === props.selfNode)
  const localGet = () => (isLocal.value && typeof props.usageApi?.usageGet === 'function' && props.friend?.partnerId ? props.usageApi.usageGet : null)
  async function loadLocal() {
    const get = localGet(), pid = props.friend?.partnerId
    if (!get) { localUsage.value = null; return }
    try { const r = await get(pid); if (pid === props.friend?.partnerId) localUsage.value = r ?? null }
    catch (e) { console.info('[ASN] [用量] 讀本機用量失敗：', typeof e === 'string' ? e : e?.message ?? String(e)) }   // 讀不到就沿用後台那份，不上畫面
  }
  onMounted(() => { timer = setInterval(() => { tick.value++; void loadLocal() }, USAGE_TICK_MS); void loadLocal() })
  watch(() => [props.friend?.partnerId, isLocal.value, props.usageApi], () => { localUsage.value = null; void loadLocal() })
  const usageV = computed(() => {
    void tick.value
    const friend = props.friend && isLocal.value ? { ...props.friend, usage: mergeLocalUsage(props.friend.usage, localUsage.value) } : props.friend
    const account = typeof props.usageAccount === 'function' ? props.usageAccount(friend) : null   // 查帳號用合併後的夥伴（本機旗標在 usage.customConfig）
    return usageView(friend, { local: calcMap.value[keyOf()] ?? null, account, isLocal: isLocal.value, compactLimit: isLocal.value ? props.compactLimit : null })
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
  return { usageV, usageShown, usageRecalc }
}
