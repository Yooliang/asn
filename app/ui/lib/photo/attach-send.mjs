// 「送一張附件」（#2479 清債）：電腦的對話窗（pages/list/chat-open.mjs）與手機的對話頁（pages/m/use-chats.mjs）原本各抄一份。
// 群組走 hub.postAttachment，一對一走 core.sendAttachment；任何一步丟例外都轉成 { ok: false, error }，不往外丟。
import { isRoomChat, roomIdOf } from '../mobile/mobile-rooms.mjs'

/**
 * hub：群組中心（房間發言與附件）；getCore：呼叫時才去拿 core（手機的 core 要等開機後才有，所以不能直接傳值）；
 * afterRoomPost(id)：群組附件送完、讀 hub.st.note 之前各端自己的重畫（電腦＝pushLog(id)，手機＝在對話分頁時重讀那個群組）。
 * 回傳的函式：(id, item, caption, done)；done（選填）收 { ok, error }：一次選多張時等這張的結果再送下一張（#1497）。
 */
export const createSendAttachTo = ({ hub, getCore, afterRoomPost }) => async (id, item, caption, done) => {
  let r
  try {
    if (isRoomChat(id)) { const ok = await hub.postAttachment(roomIdOf(id), item, caption); afterRoomPost(id); r = ok ? { ok: true } : { ok: false, error: hub.st.note || '沒有傳出去' } }
    else { r = await getCore().sendAttachment(id, item, caption); if (!r.ok) console.info('[ASN] attachment failed', r.error) }
  } catch (e) { r = { ok: false, error: String(e?.message ?? e) } }
  if (typeof done === 'function') done({ ok: r.ok !== false, error: r.error ?? '' })
  return r
}
