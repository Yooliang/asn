import { askFor, boxView, waitTone } from './ask-box.mjs'
import { createAskOrigin } from './ask-origin.mjs'

export function createAskView({ friend, friends, session, canOpen, viaRemote = () => false, ops = null, scroll, originOpts = {} }) {
  const { computed, watch, nextTick, shallowRef } = globalThis.Vue
  const { pq, pqQuietId, pqWaiting, permView, permHold, permOn } = session
  const seenRed = shallowRef(new Set())
  watch(
    () => (friends() ?? []).map(f => ({ id: f.id, tone: waitTone(f, pqWaiting.value, pqQuietId.value), asked: !!askFor(pqWaiting.value, f) })),
    rows => { seenRed.value = new Set(rows.filter(r => r.tone && (r.asked ? r.tone === 'danger' : seenRed.value.has(r.id))).map(r => r.id)) },
    { immediate: true },
  )
  const redden = (id, tone) => (tone && seenRed.value.has(id) ? 'danger' : tone)
  const mark = (id, tone) => {
    const red = tone === 'danger'
    if (seenRed.value.has(id) !== red) seenRed.value = new Set(red ? [...seenRed.value, id] : [...seenRed.value].filter(x => x !== id))
  }
  const askHere = computed(() => (pq.cur && pq.friendId && pq.friendId === friend()?.id ? pq : null))
  const quietNow = () => !!pqQuietId.value && pqQuietId.value === friend()?.id
  const origin = createAskOrigin({
    ...originOpts, ops, friend,
    needed: () => viaRemote() && boxView({ friend: friend(), ask: askHere.value, canOpen: canOpen(), quiet: quietNow() })?.mode === 'open',
  })
  const askBox = computed(() => {
    const box = boxView({ friend: friend(), ask: askHere.value, canOpen: canOpen(), quiet: quietNow(), origin: origin.verdict.value })
    return box && !askHere.value ? { ...box, tone: redden(friend()?.id, box.tone) } : box
  })
  const askBody = computed(() => (askHere.value ? { ask: pq, view: permView.value, holding: permHold.state.key, acts: permOn } : null))
  watch(() => (askBox.value ? `${friend()?.id}\n${askHere.value?.cur.id ?? ''}` : ''), key => { if (key) nextTick(scroll) })
  const handOf = f => redden(f?.id, waitTone(f, pqWaiting.value, pqQuietId.value))
  return { askBox, askBody, handOf, mark }
}
