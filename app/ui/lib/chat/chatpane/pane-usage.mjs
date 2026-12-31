import { mergeLocalUsage, usageView } from '../../usage/usage-model.mjs'
import { runRecalc } from '../../usage/usage-recalc.mjs'
import { createSinceFlow, runSince } from '../../usage/usage-since.mjs'

export const USAGE_TICK_MS = 60_000
const gotNow = usage => (usage ? { ...usage, got_at: Date.now() } : null)

export function usePaneUsage({ props, isRoom, isNotice, tell }) {
  const { ref, computed, watch, onMounted, onBeforeUnmount } = globalThis.Vue
  const calcMap = ref({})
  const sinceMap = ref({})
  const sinceOver = ref({})
  const tick = ref(0)
  const sinceTick = ref(0)
  const localUsage = ref(null)
  let timer = null, offlineTimer = null
  const flow = createSinceFlow({ onChange: () => { sinceTick.value++ } })
  onBeforeUnmount(() => { if (timer) clearInterval(timer); timer = null; clearTimeout(offlineTimer); flow.dispose() })
  const keyOf = () => props.friend?.partnerId || props.friend?.id || ''
  const isLocal = computed(() => !!props.selfNode && props.friend?.node === props.selfNode)
  const localGet = () => (isLocal.value && typeof props.usageApi?.usageGet === 'function' && props.friend?.partnerId ? props.usageApi.usageGet : null)
  let logged = ''
  async function loadLocal() {
    const get = localGet(), pid = props.friend?.partnerId
    if (!get) { localUsage.value = null; return }
    try { const r = await get(pid); logged = ''; if (pid === props.friend?.partnerId) localUsage.value = gotNow(r) }
    catch (e) {
      if (pid === props.friend?.partnerId) localUsage.value = null
      const why = typeof e === 'string' ? e : e?.message ?? String(e)
      if (logged !== `${pid}\n${why}`) console.info('[ASN] [用量] 讀本機用量失敗：', why)
      logged = `${pid}\n${why}`
    }
  }
  onMounted(() => { timer = setInterval(() => { tick.value++; void loadLocal() }, USAGE_TICK_MS); void loadLocal() })
  watch([() => props.friend?.partnerId, isLocal, () => props.usageApi], () => { localUsage.value = null; void loadLocal() })
  watch(() => keyOf(), () => flow.resetConfirm())
  const clearOffline = k => { const cur = sinceMap.value[k]; if (cur?.offline) sinceMap.value = { ...sinceMap.value, [k]: { ...cur, offline: false } } }
  watch(() => props.friend?.usage, () => clearOffline(keyOf()))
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
    if (r.ok && r.usage) localUsage.value = gotNow(r.usage)
    calcMap.value = { ...calcMap.value, [k]: { running: false, error: r.ok ? '' : r.error } }
    if (!r.ok) tell('usage_recalc_failed', { text: r.error })
    if (r.ok && !r.usage) await loadLocal()
  }
  const sinceApi = () => [props.usageApi, props.agentApi].find(a => typeof a?.partnerUsageSince === 'function') ?? null
  const setMark = (k, mark) => { sinceMap.value = { ...sinceMap.value, [k]: mark } }
  function applySince(k, base, r) {
    if (r.ok) {
      sinceOver.value = { ...sinceOver.value, [k]: { base, at: r.sinceAt } }
      setMark(k, { fail: '', offline: false })
      tell('usage_since_done', { text: r.text })
    } else if (r.kind === 'offline') {
      setMark(k, { fail: '', offline: true })
      clearTimeout(offlineTimer)
      if (timer !== null) offlineTimer = setTimeout(() => clearOffline(k), USAGE_TICK_MS)
    } else { setMark(k, { fail: r.text, offline: false }); tell('usage_since_failed', { text: r.text }) }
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
