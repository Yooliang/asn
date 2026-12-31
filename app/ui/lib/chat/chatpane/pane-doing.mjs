import { DOING_EVENT, cleanRuns, doneRuns, liveRun, joinRuns } from '../../partner/doing.mjs'

const { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } = Vue
const TICK_MS = 1000

export function usePaneDoing({ props, followTail }) {
  const runs = shallowRef([])
  const now = ref(Date.now())
  const who = computed(() => {
    const f = props.friend
    const here = f && f.room !== true && f.partnerId && props.selfNode && f.node === props.selfNode
    return here && typeof props.agentApi?.partnerDoing === 'function' ? f.partnerId : ''
  })
  const live = computed(() => (who.value ? liveRun(runs.value) : null))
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
  watch(who, id => { runs.value = []; if (id) void load(id) }, { immediate: true })
  const off = props.eventHub?.subscribe(DOING_EVENT, p => { if (p?.partner_id && p.partner_id === who.value) take(p.runs, some => joinRuns(runs.value, some)) })

  let timer = null
  watch(() => Boolean(live.value && props.active), on => {
    clearInterval(timer)
    now.value = Date.now()
    timer = on ? setInterval(() => { now.value = Date.now() }, TICK_MS) : null
  }, { immediate: true })
  watch(() => [live.value?.mail, live.value?.count], follow)
  onBeforeUnmount(() => { clearInterval(timer); off?.() })

  return { doingLive: live, doingNow: now, doingOf: m => done.value.get(m) ?? null, onDoingSize: follow }
}
