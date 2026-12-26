import { rosterListItems } from '../chat/search.mjs'

export const TERM_GROUP_KEY = 'terms'
export const TERM_GROUP_LABEL = '終端'

export const termsOnPage = (terms, page) => rosterListItems(terms, { ...page, pins: [] })
export const holdsTerms = (g, selfNode) => g.kind === TERM_GROUP_KEY || (g.kind === 'device' && g.node === selfNode)

export function withTermGroup(groups, terms, selfNode) {
  if (!terms.length || groups.some(g => holdsTerms(g, selfNode))) return groups
  const at = groups.findIndex(g => g.kind === 'archived')
  const own = { key: TERM_GROUP_KEY, kind: TERM_GROUP_KEY, label: `${TERM_GROUP_LABEL} (${terms.length})`, items: [] }
  return at < 0 ? [...groups, own] : [...groups.slice(0, at), own, ...groups.slice(at)]
}
