import { challengeOf } from './browser-login.mjs'

export async function accountMark(readStatus, { subtle, warn = console.warn } = {}) {
  try {
    const email = String((await readStatus())?.email ?? '').trim().toLowerCase()
    return email ? await challengeOf(email, subtle) : ''
  } catch (e) { warn('[ASN] account mark unreadable, local chats kept', String(e?.message ?? e)); return '' }
}

export async function ownedByOther(chats, mark, { warn = console.warn } = {}) {
  if (!mark) return false
  try {
    const saved = await chats.load()
    if (typeof saved?.account === 'string') return saved.account !== mark
    await chats.save({ ...saved, account: mark })
  } catch (e) { warn('[ASN] chats owner check failed, local chats kept', String(e?.message ?? e)) }
  return false
}

export const chatsOfAccount = (chats, mark) => (mark ? { load: () => chats.load(), save: data => chats.save({ ...data, account: mark }) } : chats)
