// 對話裡的選項框接到畫面上（asn#2439），手機與電腦共用：組框的資料、出框時捲到最下面、名單上的大手。
// 請求狀態與送出在 ask-session.mjs，要畫什麼在 ask-box.mjs，這裡不查也不送。
import { boxView, waitTone } from './ask-box.mjs'

/**
 * friend：開著的那一則對話；session：createAskSession() 的回傳；canOpen：這裡開不開得了那位的終端
 * scroll：捲到對話最下面
 */
export function createAskView({ friend, session, canOpen, scroll }) {
  const { computed, watch, nextTick } = globalThis.Vue
  const { pq, pqQuietId, pqWaiting, permView, permHold, permOn } = session
  const askHere = computed(() => (pq.cur && pq.friendId && pq.friendId === friend()?.id ? pq : null))
  const askBox = computed(() => boxView({ friend: friend(), ask: askHere.value, canOpen: canOpen(), quiet: !!pqQuietId.value && pqQuietId.value === friend()?.id }))
  const askBody = computed(() => (askHere.value ? { ask: pq, view: permView.value, holding: permHold.state.key, acts: permOn } : null))
  // 框出現或換了一筆：捲到最下面讓人看得到
  watch(() => (askBox.value ? `${friend()?.id}\n${askHere.value?.cur.id ?? ''}` : ''), key => { if (key) nextTick(scroll) })
  // 名單上的大手（#3090）：手上有的請求拿來分紅黃，剛按過的那位先收掉
  const handOf = f => waitTone(f, pqWaiting.value, pqQuietId.value)
  return { askBox, askBody, handOf }
}
