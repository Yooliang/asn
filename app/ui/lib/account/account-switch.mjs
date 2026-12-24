import { challengeOf } from './browser-login.mjs'
import { patchWithFallback } from '../settings/settings-save.mjs'

export const PERSONAL_FIELDS = ['me', 'chatPins', 'deviceOrder', 'deviceShown', 'deviceRemoved', 'deviceRev', 'deviceSynced', 'lastChat', 'pinnedChat', 'session']

export async function accountMark(readStatus, { subtle, warn = console.warn } = {}) {
  try {
    const email = String((await readStatus())?.email ?? '').trim().toLowerCase()
    return email ? await challengeOf(email, subtle) : ''
  } catch (e) { warn('[ASN] 讀不到現在是哪個帳號，本機的對話先照舊', String(e?.message ?? e)); return '' }
}

const ofOther = (saved, mark) => typeof saved?.account === 'string' && saved.account !== mark

export const chatsOfAccount = (store, mark) => (mark ? {
  load: async () => { const saved = await store.load(); return ofOther(saved, mark) ? null : saved },
  save: data => store.save({ ...data, account: mark }),
} : store)

export async function leaveLastAccount({ me, chats, saved, mark, warn = console.warn }) {
  if (!mark) return saved
  let mine = saved
  try {
    const last = await chats.load()
    if (last?.account === mark) return saved
    if (ofOther(last, mark)) {
      mine = Object.fromEntries(Object.entries(saved).filter(([k]) => !PERSONAL_FIELDS.includes(k)))
      await patchWithFallback(me, Object.fromEntries(PERSONAL_FIELDS.map(k => [k, null])), mine, { warn })
    }
    await chats.save({ ...(ofOther(last, mark) ? {} : last), account: mark })
  } catch (e) { warn('[ASN] 換了帳號，前一個帳號留在本機的內容沒清掉，下次開啟再清', String(e?.message ?? e)) }
  return mine
}
