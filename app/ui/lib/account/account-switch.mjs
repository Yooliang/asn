import { challengeOf } from './browser-login.mjs'

export async function accountMark(readStatus, { subtle, warn = console.warn } = {}) {
  try {
    const email = String((await readStatus())?.email ?? '').trim().toLowerCase()
    return email ? await challengeOf(email, subtle) : ''
  } catch (e) { warn('[ASN] 讀不到現在是哪個帳號，本機的對話先照舊', String(e?.message ?? e)); return '' }
}

export async function ownedByOther(chats, mark, { warn = console.warn } = {}) {
  if (!mark) return false
  try {
    const saved = await chats.load()
    if (typeof saved?.account === 'string') return saved.account !== mark
    await chats.save({ ...saved, account: mark })
  } catch (e) { warn('[ASN] 對不出本機的對話是哪個帳號的，先照舊', String(e?.message ?? e)) }
  return false
}

export const chatsOfAccount = (chats, mark) => (mark ? { load: () => chats.load(), save: data => chats.save({ ...data, account: mark }) } : chats)
