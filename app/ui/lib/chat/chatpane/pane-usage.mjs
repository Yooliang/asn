// 對話底部用量列（#2708）接進 ChatPane：把這位夥伴的用量整理成畫面資料、管重新計算的進行狀態、每分鐘重算一次「資料是否太舊」。
// 畫面元件與整理規則在 lib/usage/；這裡只接線。電腦與手機同一份，手機另外把「按一下」交給外面升起抽屜（emit 'usage-open'）。
import { usageView } from '../../usage/usage-model.mjs'
import { runRecalc } from '../../usage/usage-recalc.mjs'

export const USAGE_TICK_MS = 60_000   // 多久重看一次「資料太舊」（太舊的算法用後台給的距今秒數，這裡只是讓畫面跟著更新）

export function usePaneUsage({ props, isRoom, isNotice }) {
  const { ref, computed, onBeforeUnmount } = globalThis.Vue
  const calcMap = ref({})                 // { [夥伴代號 或 friend.id]: { running, error } }：這個畫面自己按下去的重新計算狀態
  const tick = ref(0)
  const timer = setInterval(() => { tick.value++ }, USAGE_TICK_MS)
  onBeforeUnmount(() => clearInterval(timer))
  const keyOf = () => props.friend?.partnerId || props.friend?.id || ''
  // 重新計算只算夥伴所在的那台電腦；沒給本機節點代號（手機）一律不算本機
  const isLocal = computed(() => !!props.selfNode && props.friend?.node === props.selfNode)
  const usageV = computed(() => {
    void tick.value
    const account = typeof props.usageAccount === 'function' ? props.usageAccount(props.friend) : null
    return usageView(props.friend, { local: calcMap.value[keyOf()] ?? null, account, isLocal: isLocal.value })
  })
  // 用量列只給一對一的夥伴；群組與通知對話沒有。手機關掉開關（usageBar=false）就整條不顯示
  const usageShown = computed(() => props.usageBar !== false && !!props.friend && !isRoom.value && !isNotice.value)
  async function usageRecalc() {
    const k = keyOf(), cur = calcMap.value[k]
    if (!k || cur?.running || usageV.value.recalc?.disabled) return
    calcMap.value = { ...calcMap.value, [k]: { running: true, error: '' } }
    const api = props.usageApi || props.agentApi
    const r = await runRecalc({ api, partnerId: props.friend?.partnerId || '' })
    calcMap.value = { ...calcMap.value, [k]: { running: false, error: r.ok ? '' : r.error } }
  }
  return { usageV, usageShown, usageRecalc }
}
