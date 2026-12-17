// 對話裡的選項框接到畫面上（asn#2439），手機與電腦共用：組框的資料、出框時捲到最下面、名單上的大手。
// 請求狀態與送出在 ask-session.mjs，要畫什麼在 ask-box.mjs，這裡不查也不送。
import { askFor, boxView, waitTone } from './ask-box.mjs'
import { createAskOrigin } from './ask-origin.mjs'

/**
 * friend：開著的那一則對話；friends：名單；session：createAskSession() 的回傳；canOpen：這裡開不開得了那位的終端
 * scroll：捲到對話最下面
 */
export function createAskView({ friend, friends, session, canOpen, viaRemote = () => false, ops = null, scroll, originOpts = {} }) {
  const { computed, watch, nextTick, shallowRef } = globalThis.Vue
  const { pq, pqQuietId, pqWaiting, permView, permHold, permOn } = session
  // 電腦只拿得到正在看那位的請求：看過是紅的記著，切走後那位還在等就維持紅（拿得到請求時以請求為準）
  const seenRed = shallowRef(new Set())
  watch(
    () => (friends() ?? []).map(f => ({ id: f.id, tone: waitTone(f, pqWaiting.value, pqQuietId.value), asked: !!askFor(pqWaiting.value, f) })),
    rows => { seenRed.value = new Set(rows.filter(r => r.tone && (r.asked ? r.tone === 'danger' : seenRed.value.has(r.id))).map(r => r.id)) },
    { immediate: true },
  )
  const redden = (id, tone) => (tone && seenRed.value.has(id) ? 'danger' : tone)
  // 沒點開的那些另外拿到的顏色（desk-hands.mjs，#3101）：和看過的記在同一份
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
  // 框出現或換了一筆：捲到最下面讓人看得到
  watch(() => (askBox.value ? `${friend()?.id}\n${askHere.value?.cur.id ?? ''}` : ''), key => { if (key) nextTick(scroll) })
  // 名單上的大手（#3090）：手上有的請求拿來分紅黃，剛按過的那位先收掉
  const handOf = f => redden(f?.id, waitTone(f, pqWaiting.value, pqQuietId.value))
  return { askBox, askBody, handOf, mark }
}
