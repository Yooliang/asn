import { mergeUnsent } from '../chat/unsent.mjs'
import { WEB_STORE_KEY } from './web-save-limit.mjs'

const read = text => { try { return JSON.parse(text) } catch (e) { console.warn('[ASN] saved unsent unreadable, keeping this tab only', String(e?.message ?? e)); return null } }

export function keepOtherTabs(before, now) {
  if (typeof before !== 'string' || !before.includes('"unsent')) return now
  const old = read(before), next = read(now)
  return old && next && old.account === next.account ? JSON.stringify(mergeUnsent(old, next)) : now
}

export const onOtherTabSaved = ({ unsent, load }) => async e => {
  if (e?.key === WEB_STORE_KEY && unsent.waiting()) unsent.settle((await load())?.unsentGone)
}
