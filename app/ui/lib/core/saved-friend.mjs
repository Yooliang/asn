import { savedUnread } from '../chat/read-sync.mjs'
import { isMergedAway } from '../notice/notice.mjs'

const optStr = (key, v) => (typeof v === 'string' && v.trim() ? { [key]: v.trim() } : {})
export const savedFriendOf = f => ({
  id: f.id, node: f.node, agent: f.agent, nick: f.nick, psm: f.psm, engine: f.engine,
  ...optStr('model', f.model), ...optStr('device', f.device), ...optStr('kind', f.kind),
  ...(f.partnerId ? { partnerId: f.partnerId } : {}), lastAt: f.lastAt ?? 0, known: true, onRoster: f.onRoster === true, ...(savedUnread(f) ? { unread: savedUnread(f) } : {}),
  ...(f.cloudNode === true ? { cloudNode: true } : {}),
  ...(f.isNotice === true ? { isNotice: true } : {}), ...(isMergedAway(f) ? { mergedInto: f.mergedInto } : {}),
})
export const restoredFriendOf = ({ model, device, kind, cloudNode, ...rest }) => ({ ...rest, ...optStr('model', model), ...optStr('device', device), ...optStr('kind', kind), ...(cloudNode === true ? { cloudNode: true } : {}) })
