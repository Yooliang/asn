// 手機對話頁的選項框（asn#2439）接到畫面上：組框的資料、名字下那行、開終端、出框時捲到最下面、頂端那一條點了進對話。
// 請求狀態與送出在 use-ops-requests 的 pq，這裡不查也不送。
import { boxView, plateWaiting } from '../../lib/notice/ask-box.mjs'

const { computed, watch, nextTick } = Vue

export function useAskBox({ chatFriend, chatPaneEl, chatPlate, headTerm, openChat, askBeforeLeave, pq, pqBar, pqQuietId, permView, permHold, permOn }) {
  const askHere = computed(() => (pq.cur && pq.friendId && pq.friendId === chatFriend.value?.id ? pq : null))
  const askBox = computed(() => boxView({ friend: chatFriend.value, ask: askHere.value, canOpen: !!headTerm.value, quiet: !!pqQuietId.value && pqQuietId.value === chatFriend.value?.id }))
  const askBody = computed(() => (askHere.value ? { ask: pq, view: permView.value, holding: permHold.state.key, acts: permOn } : null))
  const askPlate = computed(() => plateWaiting(chatPlate.value, askBox.value?.headLine))
  const openAskTerm = () => { chatPaneEl.value?.showTerm?.() }
  // 框出現或換了一筆：捲到最下面讓人看得到
  watch(() => (askBox.value ? `${chatFriend.value?.id}\n${askHere.value?.cur.id ?? ''}` : ''), key => { if (key) nextTick(() => chatPaneEl.value?.scrollDown?.()) })
  // 頂端那一條：進那位的對話（畫面上還有沒抄下來的金鑰時照舊先問）；認不出是哪位的那一條點了沒有動作
  const openAskBar = () => { const b = pqBar.value; if (b?.friendId) askBeforeLeave(null, () => openChat(b.friendId)) }
  return { askBox, askBody, askPlate, openAskTerm, openAskBar }
}
