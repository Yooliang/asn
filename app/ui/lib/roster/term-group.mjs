import { rosterListItems } from '../chat/search.mjs'

export const TERM_GROUP_KEY = 'terms'
export const TERM_GROUP_LABEL = '終端'

export const termsOnPage = (terms, page) => rosterListItems(terms, { ...page, pins: [] })

export function withTermGroup(groups, terms, selfNode) {
  if (!terms.length) return groups
  const here = groups.findIndex(g => g.kind === 'device' && g.node === selfNode)
  if (here >= 0) return groups.map((g, i) => (i === here ? { ...g, terms } : g))
  const at = groups.findIndex(g => g.kind === 'archived')
  const own = { key: TERM_GROUP_KEY, kind: TERM_GROUP_KEY, label: `${TERM_GROUP_LABEL} (${terms.length})`, items: [], terms }
  return at < 0 ? [...groups, own] : [...groups.slice(0, at), own, ...groups.slice(at)]
}
