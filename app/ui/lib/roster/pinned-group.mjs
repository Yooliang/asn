import { isPinned } from '../chat/chat-pins.mjs'
import { PENDING_GROUP_KEYS } from './activity.mjs'

export const PIN_GROUP_KEY = 'pinned'
export const PIN_GROUP_LABEL = '釘選'
const OTHER_KINDS = ['none', 'archived', 'unread', 'notice']

export function withPinnedGroup(groups, pins, cmp = null) {
  const taken = [], rest = []
  for (const g of groups) {
    if (g.project) {
      taken.push(...g.items.filter(f => !f.roomRow && isPinned(pins, f.id)))
      rest.push(g)
      continue
    }
    const keep = OTHER_KINDS.includes(g.kind) || PENDING_GROUP_KEYS.includes(g.key) ? g.items : g.items.filter(f => f.roomRow || !isPinned(pins, f.id))
    if (keep.length === g.items.length) { rest.push(g); continue }
    taken.push(...g.items.filter(f => !keep.includes(f)))
    if (keep.length) rest.push({ ...g, items: keep })
  }
  if (!taken.length) return groups
  return [{ key: PIN_GROUP_KEY, kind: PIN_GROUP_KEY, label: PIN_GROUP_LABEL, items: cmp ? taken.sort(cmp) : taken }, ...rest]
}
