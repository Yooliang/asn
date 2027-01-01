import { DOING_EVENT, cleanRuns, doneRuns, liveRun, joinRuns } from '../../partner/doing.mjs'
import { createFarDoing } from '../../partner/doing-far.mjs'
import { partnerEngine } from '../../partner/partner-ops.mjs'

const { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } = Vue
const TICK_MS = 1000

export function usePaneDoing({ props, followTail }) {
  const runs = shallowRef([])
  const now = ref(Date.now())
  const cut = ref(false)
  const seen = ref(props.screen?.visible?.() !== false)
  const canLoad = () => typeof props.agentApi?.partnerDoing === 'function'
  const who = computed(() => {
    const f = props.friend
    return f && f.room !== true && f.partnerId && props.selfNode && f.node === props.selfNode && canLoad() ? f.partnerId : ''
  })
  const farKey = computed(() => {
    const f = props.friend
    const far = f && f.room !== true && f.partnerId && f.node && f.node !== props.selfNode && (props.selfNode || !canLoad()) && partnerEngine(f) === 'acp'
    return far && typeof props.doingApi?.doingWatch === 'function' ? JSON.stringify({ node: f.node, partnerId: f.partnerId }) : ''
  })
  const live = computed(() => liveRun(runs.value))
  const done = computed(() => doneRuns(runs.value, runs.value.length ? props.log : []))
  const take = (raws, join) => {
    now.value = Date.now()
    runs.value = join(cleanRuns(raws, now.value))
  }
  const follow = () => { void nextTick(() => followTail()) }

  async function load(id) {
    try {
      const got = await props.agentApi.partnerDoing(id)
      if (id === who.value) take(got, all => joinRuns(all, runs.value))
    } catch (e) { console.warn('[ASN]', 'partner steps unreadable:', String(e?.message ?? e)) }
  }
  let far = null
  let offSeen = null
  const look = () => { if (props.active && seen.value) far?.start(); else far?.stop() }
  watch(() => [who.value, farKey.value], ([id, key]) => {
    far?.stop()
    runs.value = []
    cut.value = false
    far = key ? createFarDoing({
      who: JSON.parse(key), ask: req => props.doingApi.doingWatch(req),
      onRuns: (raws, all) => take(raws, some => (all ? some : joinRuns(runs.value, some))),
      onCut: v => { cut.value = v },
    }) : null
    offSeen?.()
    offSeen = (far && props.screen?.onVisibility(() => { seen.value = props.screen.visible() })) || null
    if (id) void load(id)
    look()
  }, { immediate: true })
  watch(() => props.active && seen.value, look)
  const off = props.eventHub?.subscribe(DOING_EVENT, p => {
    if (far) far.hear(p ?? {})
    else if (p?.partner_id && p.partner_id === who.value) take(p.runs, some => joinRuns(runs.value, some))
  })

  let timer = null
  watch(() => Boolean(live.value && props.active), on => {
    clearInterval(timer)
    now.value = Date.now()
    timer = on ? setInterval(() => { now.value = Date.now() }, TICK_MS) : null
  }, { immediate: true })
  watch(() => [live.value?.mail, live.value?.count], follow)
  onBeforeUnmount(() => { clearInterval(timer); far?.stop(); offSeen?.(); off?.() })

  return { doingLive: live, doingNow: now, doingCut: cut, doingOf: m => done.value.get(m) ?? null, onDoingSize: follow }
}
