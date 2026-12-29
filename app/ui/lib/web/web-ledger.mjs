import { accountOfToken } from './web-session.mjs'

export function forgetOnLeave(session, forget) {
  let who = accountOfToken(session.token())
  return session.onChange(() => {
    const now = accountOfToken(session.token())
    if (now === who) return
    who = now
    forget()
  })
}
