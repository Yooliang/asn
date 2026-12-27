import { isRoomChat, roomIdOf } from '../mobile/mobile-rooms.mjs'
import { withFileName } from './photo.mjs'

export const createSendAttachTo = ({ hub, getCore, afterRoomPost }) => async (id, item, caption, done) => {
  let r
  try {
    if (isRoomChat(id) && item?.lost) r = { ok: false, error: item.lost }
    else if (isRoomChat(id)) { const ok = await hub.postAttachment(roomIdOf(id), item, caption); afterRoomPost(id); r = ok ? { ok: true } : { ok: false, error: hub.st.note || '沒有傳出去' } }
    else { r = await getCore().sendAttachment(id, item, caption); if (!r.ok) console.info('[ASN] attachment failed', r.error) }
  } catch (e) { r = { ok: false, error: String(e?.message ?? e) } }
  if (typeof done === 'function') done({ ok: r.ok !== false, error: r.error ?? '', ...(r.noted === true ? { noted: true } : {}) })
  return r.ok === false ? { ...r, line: withFileName(item?.name, r.error) } : r
}
