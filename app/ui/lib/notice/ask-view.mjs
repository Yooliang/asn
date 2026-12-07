// 對話裡的選項框接到畫面上（asn#2439），手機與電腦共用：組框的資料、出框時捲到最下面。
// 請求狀態與送出在 ask-session.mjs，要畫什麼在 ask-box.mjs，這裡不查也不送。
import { boxView } from './ask-box.mjs'

/**
 * friend：開著的那一則對話；session：createAskSession() 的回傳；canOpen：這裡開不開得了那位的終端
 * silent：沒有請求時，這位要不要連框都不出（畫面別處已經在說了）；scroll：捲到對話最下面
 */
export function createAskView({ friend, session, canOpen, silent = () => false, scroll }) {
  const { computed, watch, nextTick } = globalThis.Vue
  const { pq, pqQuietId, permView, permHold, permOn } = session
  const askHere = computed(() => (pq.cur && pq.friendId && pq.friendId === friend()?.id ? pq : null))
  const askBox = computed(() => boxView({ friend: friend(), ask: askHere.value, canOpen: canOpen(), quiet: (!!pqQuietId.value && pqQuietId.value === friend()?.id) || silent(friend()) }))
  const askBody = computed(() => (askHere.value ? { ask: pq, view: permView.value, holding: permHold.state.key, acts: permOn } : null))
  // 框出現或換了一筆：捲到最下面讓人看得到
  watch(() => (askBox.value ? `${friend()?.id}\n${askHere.value?.cur.id ?? ''}` : ''), key => { if (key) nextTick(scroll) })
  return { askBox, askBody }
}
