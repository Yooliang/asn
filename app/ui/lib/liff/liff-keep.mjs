import { createTabKeep, createWebDrafts } from '../web/web-drafts.mjs'
import { accountOfToken } from '../web/web-session.mjs'

export const LIFF_UNSENT_KEY = 'asnLiffUnsent'
export const LIFF_UNSENT_MAX = 600_000

export function createLiffKeep({ storage, session, log }) {
  let who = ''
  const owner = () => (who = accountOfToken(session.token()) || who)
  return {
    drafts: createWebDrafts({ storage, owner, log }),
    unsent: createTabKeep({ storage, owner, key: LIFF_UNSENT_KEY, what: 'unsent ', max: LIFF_UNSENT_MAX, clean: kept => kept ?? {}, log }),
  }
}
