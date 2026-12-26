import { DEFAULT_SORT_BY, groupItems, normalizeSortBy, pageItems } from '../roster/dims.mjs'
import { activityRank, levelOf } from '../roster/activity.mjs'
import { withoutAsn } from '../roster/roster.mjs'
import { isPinned } from './chat-pins.mjs'
import { byName } from '../core/value.mjs'

export function normalizeSearchQuery(raw) {
  return String(raw ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase().replace(/臺/g, '台')
}

export function friendMatchesQuery(friend, q, plainText) {
  if (!q) return true
  return normalizeSearchQuery(plainText(friend?.nick ?? '')).includes(q)
}

const statusRank = s => (s === 'offline' ? 1 : 0)

export function pinnedRecentOrder(pins) {
  const at = f => (Number.isFinite(f?.lastAt) ? f.lastAt : 0)
  return (a, b) => (isPinned(pins, b.id) - isPinned(pins, a.id)) || (at(b) - at(a)) || byName(a.nick, b.nick)
}

export function rosterOrder(pins, sortBy) {
  const by = normalizeSortBy(sortBy)
  if (by === DEFAULT_SORT_BY) return pins ? pinnedRecentOrder(pins) : null
  const recent = pinnedRecentOrder(null)
  const name = (a, b) => byName(a.nick, b.nick)
  const id = (a, b) => String(a.id ?? '').localeCompare(String(b.id ?? ''))
  const pin = (a, b) => isPinned(pins, b.id) - isPinned(pins, a.id)
  if (by === 'name') return (a, b) => pin(a, b) || name(a, b) || recent(a, b) || id(a, b)
  return (a, b) => pin(a, b) || (activityRank(levelOf(a)) - activityRank(levelOf(b))) || recent(a, b) || id(a, b)
}

export function sortFriends(items, cmp = null) {
  return [...items].sort(cmp ?? ((a, b) => statusRank(a.status) - statusRank(b.status) || byName(a.nick, b.nick)))
}

export function rosterListItems(friends, { tabDim, tabKey, query, plainText, pins, sortBy, searchKey = null }) {
  const q = normalizeSearchQuery(query)
  const match = f => friendMatchesQuery(f, q, plainText)
  const cmp = rosterOrder(pins, sortBy)
  if (q) return searchKey ? pageItems(withoutAsn(friends), tabDim, searchKey, match, cmp) : sortFriends(withoutAsn(friends).filter(match), cmp)
  return pageItems(friends, tabDim, tabKey, match, cmp)
}

export function rosterShownGroups(friends, { tabDim, tabKey, groupDim, selfNode, selfName, nodeNames, deviceOrder, groupOrder, query, plainText, pins, sortBy, searchKey, projects = null, rooms = [] }) {
  const items = rosterListItems(rooms.length ? [...friends, ...rooms] : friends, { tabDim, tabKey, query, plainText, pins, sortBy, searchKey })
  return groupItems(items, groupDim, { selfNode, selfName, nodeNames, deviceOrder, groupOrder, cmp: rosterOrder(pins, sortBy), projects })
}
