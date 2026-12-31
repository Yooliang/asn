import { msgOf } from '../notice/plain-errors.mjs'
import { accountOfToken } from './web-session.mjs'

function accountIn(session) {
  try { return accountOfToken(session.token()) } catch (e) {
    console.info('[ASN]', `ledger owner unreadable, treating it as someone else: ${msgOf(e)}`)
    return null
  }
}

export function forgetOnLeave(session, forget) {
  let who = accountIn(session)
  return session.onChange(() => {
    const now = accountIn(session)
    if (now !== null && now === who) return
    who = now
    forget()
  })
}
