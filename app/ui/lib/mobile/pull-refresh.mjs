import { BACKFILL_GAP_MS, PTR_LOADING_H, PULL_TEXT, backfillQueue, pullHeight, pullPhase, pullRatio, shouldRefreshOnRelease } from './mobile.mjs'

const sleep = ms => new Promise(r => setTimeout(r, ms))

export function createNarrowPtr({ reactive, enabled, refreshAll, locked = () => false, wait = sleep }) {
  const ptr = reactive({ h: 0, ratio: 0, phase: 'idle', dragging: false, el: null, busy: false })
  let y0 = null
  const set = h => { ptr.h = h; ptr.ratio = pullRatio(h); ptr.phase = pullPhase(h, ptr.busy) }
  const top = () => (ptr.el?.scrollTop ?? 1) <= 0
  const start = e => { y0 = enabled() && !ptr.busy && top() && e.touches.length === 1 ? e.touches[0].clientY : null }
  const move = e => {
    if (y0 === null) return
    if (locked()) { y0 = null; ptr.dragging = false; set(0); return }
    const dy = e.touches[0].clientY - y0
    if (dy <= 0 || !top()) { if (ptr.h) { set(0); ptr.dragging = false } return }
    if (e.cancelable) e.preventDefault()
    ptr.dragging = true
    set(pullHeight(dy))
  }
  const cancel = () => {
    if (y0 === null) return
    y0 = null; ptr.dragging = false
    set(0)
  }
  const end = async () => {
    if (y0 === null) return
    y0 = null; ptr.dragging = false
    if (!shouldRefreshOnRelease(ptr.h, ptr.busy)) { set(0); return }
    const t0 = Date.now()
    ptr.busy = true; ptr.h = PTR_LOADING_H; ptr.phase = 'loading'
    try { await refreshAll() } catch (e) {
      console.info('[ASN] 窄版下拉重整失敗', String(e?.message ?? e))
      ptr.busy = false
      set(0)
      return
    } finally { ptr.busy = false }
    await wait(Math.max(0, 700 - (Date.now() - t0)))
    set(0)
  }
  return { ptr, start, move, end, cancel }
}

export const makePtrZone = ({ computed }) => ({
  props: { ptr: { type: Object, required: true } },
  setup(props) { return { text: computed(() => PULL_TEXT[props.ptr.phase]) } },
  template: `<div class="narrow-ptr" :class="[ptr.phase, { 'is-dragging': ptr.dragging }]" :style="{ height: ptr.h + 'px', '--p': ptr.ratio }" :aria-hidden="ptr.h === 0">
    <svg class="narrow-ptr-bot" viewBox="140 120 220 250" width="56" height="64" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="ptrBlue" x1="20%" y1="0%" x2="80%" y2="100%"><stop offset="0%" stop-color="#3b82f6"/><stop offset="100%" stop-color="#1e3a8a"/></linearGradient>
        <linearGradient id="ptrWhite" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#ffffff"/><stop offset="100%" stop-color="#cbd5e1"/></linearGradient>
      </defs>
      <g class="narrow-ptr-body"><path d="M 180 270 C 180 270, 160 360, 250 360 C 340 360, 320 270, 320 270 Z" fill="url(#ptrBlue)"/><path d="M 190 270 C 190 270, 175 350, 250 350 C 325 350, 310 270, 310 270 Z" fill="url(#ptrWhite)"/><rect x="225" y="300" width="50" height="15" rx="7.5" fill="#f59e0b"/></g>
      <g class="narrow-ptr-head"><rect x="150" y="130" width="200" height="150" rx="75" fill="url(#ptrBlue)"/><rect x="160" y="140" width="180" height="130" rx="65" fill="url(#ptrWhite)"/><rect x="175" y="155" width="150" height="95" rx="45" fill="#0f172a"/>
        <g class="narrow-ptr-eyes" stroke="#22d3ee" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M 205 200 L 215 190 L 225 200"/><path d="M 275 200 L 285 190 L 295 200"/></g>
        <path class="narrow-ptr-smile" d="M 235 215 Q 250 225 265 215" stroke="#22d3ee" stroke-width="7" stroke-linecap="round" fill="none"/></g>
    </svg>
    <span class="narrow-ptr-tx" v-if="ptr.h > 24">{{ text }}</span>
  </div>`,
})

export function createBackfill({ order, lastOf, syncHistory, signedIn, gapMs = BACKFILL_GAP_MS, wait = sleep }) {
  const tried = new Set()
  let running = false
  return async function run() {
    if (running || !signedIn()) return
    running = true
    try {
      for (;;) {
        const [id] = backfillQueue(order(), { lastOf, tried })
        if (!id) break
        tried.add(id)
        await syncHistory(id)
        if (backfillQueue(order(), { lastOf, tried }).length === 0) break
        await wait(gapMs)
      }
    } finally { running = false }
  }
}
