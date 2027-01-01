import { isAsnWindow, withoutAsn } from './roster.mjs'
import { t } from '../i18n/t.mjs'
import { byName, uniqueStrings } from '../core/value.mjs'
import { applyDeviceOrder, withoutRemoved } from '../device/device-order.mjs'
import { deviceNameOf, unnamedLabelOf } from '../device/device-known.mjs'
import { ACTIVITY_LEVELS, PENDING_GROUP_KEYS, STATUS_GROUP_LEVELS, activityRank, levelOf, needsYouFirst } from './activity.mjs'
import { ARCHIVE_GROUP_KEY, ARCHIVE_GROUP_LABEL, isArchived } from '../partner/archive.mjs'
import { UNREAD_GROUP_KEY, UNREAD_GROUP_LABEL } from './recent.mjs'
import { ROOM_GROUP_KEY, ROOM_GROUP_LABEL } from '../mobile/mobile-rooms.mjs'
import { NO_PROJECT_LABEL } from './projects.mjs'
import { DEVICE_TAB_MAX, ENGINE_GROUP_KEYS, deviceTabs, displayVendorKey, engineKey, engineLabel, engineRank, groupInDevice, shortOf } from './tabs.mjs'

export const DIMS = [{ key: 'status', label: '狀態' }, { key: 'engine', label: '廠商' }, { key: 'device', label: '設備' }]
export const DEFAULT_DIMS = { tabDim: 'device', groupDim: 'status' }
export const NO_DIM = 'none'
export const NARROW_GROUP_DIM = 'device'
export const PROJECT_DIM = 'project'
export const TAB_DIMS = [{ key: NO_DIM, label: '不分頁' }, ...DIMS]
export const GROUP_DIMS = [{ key: NO_DIM, label: '不分組' }, ...DIMS, { key: PROJECT_DIM, label: '專案' }]
const TAB_KEYS = TAB_DIMS.map(d => d.key)
const GROUP_KEYS = GROUP_DIMS.map(d => d.key)
const STATUS_LIST = ACTIVITY_LEVELS
export const SORT_BYS = [{ key: 'recent', label: '最後對話' }, { key: 'name', label: '名字' }, { key: 'status', label: '狀態' }]
export const DEFAULT_SORT_BY = 'recent'
export const normalizeSortBy = v => (SORT_BYS.some(s => s.key === v) ? v : DEFAULT_SORT_BY)
export const ROW_LINES = Object.freeze([
  { key: 'words', get label() { return t('row_line.words') } },
  { key: 'quota', get label() { return t('row_line.quota') } },
  { key: 'account', get label() { return t('row_line.account') } },
  { key: 'place', get label() { return t('row_line.place') } },
].map(Object.freeze))
export const normalizeRowLine = v => (ROW_LINES.some(l => l.key === v) ? v : '')
export const sortByUsedBy = ({ tabDim, groupDim }) => (tabDim === 'status' ? '分頁依' : groupDim === 'status' ? '分組依' : '')
export const sortByChoices = used => SORT_BYS.map(d => ({ value: d.key, label: d.label, disabled: d.key === 'status' && used !== '', title: d.key === 'status' && used ? `已用在${used}` : '' }))

export const groupOptions = (tabDim, skin) => (skin === 'line' ? GROUP_DIMS : GROUP_DIMS.filter(d => d.key === NO_DIM || d.key !== tabDim))
const firstDimBeside = tabDim => DIMS.find(d => d.key !== tabDim).key

export const NO_PROJECT_KEY = 'project:'
export const projectGroupKey = id => `project:${id}`
const projectGroups = (items, projects) => {
  const by = new Map()
  for (const f of items) { const k = projects?.of(f.id) ?? ''; if (!by.has(k)) by.set(k, []); by.get(k).push(f) }
  const rows = [...(projects?.list ?? []).map(p => ({ id: p.id, label: p.name })), { id: '', label: NO_PROJECT_LABEL }]
  return rows.filter(r => by.has(r.id)).map(r => ({ key: projectGroupKey(r.id), kind: PROJECT_DIM, project: r.id, label: r.label, items: by.get(r.id).sort(needsYouFirst) }))
}

export const applyGroupOrder = (groups, groupOrder) => { const rank = new Map(uniqueStrings(groupOrder).map((k, i) => [k, i])); return rank.size ? groups.map((g, i) => ({ g, i })).sort((a, b) => (rank.get(a.g.key) ?? rank.size + a.i) - (rank.get(b.g.key) ?? rank.size + b.i)).map(x => x.g) : groups }
export function normalizeDims({ tabDim, groupDim, skin, groupOrder, groupPicked, sortBy, rowLine } = {}) {
  const t = TAB_KEYS.includes(tabDim) ? tabDim : DEFAULT_DIMS.tabDim
  const opts = groupOptions(t, skin).map(d => d.key)
  const picked = groupPicked === true && GROUP_KEYS.includes(groupDim)
  const g = picked || opts.includes(groupDim) ? groupDim : opts.includes(DEFAULT_DIMS.groupDim) ? DEFAULT_DIMS.groupDim : firstDimBeside(t)
  const order = uniqueStrings(groupOrder)
  const sort = normalizeSortBy(sortBy)
  return { tabDim: t, groupDim: g, ...(picked && { groupPicked: true }), ...(order.length && { groupOrder: order }), ...(sort !== DEFAULT_SORT_BY && { sortBy: sort }), ...(normalizeRowLine(rowLine) && { rowLine }) }
}
export const shownGroupDim = ({ narrow, skin, tabDim, groupDim, groupPicked } = {}) => {
  if (narrow) return groupPicked === true && GROUP_KEYS.includes(groupDim) ? groupDim : NARROW_GROUP_DIM
  return normalizeDims({ tabDim, groupDim, skin }).groupDim
}
export const withGroupDim = (cur, value, skin) => {
  if (GROUP_KEYS.includes(value)) return { groupDim: value, groupPicked: true }
  return { groupDim: normalizeDims({ tabDim: cur.tabDim, skin }).groupDim, groupPicked: false }
}
export function loadDims(saved) {
  const s = saved ?? {}
  if (s.tabDim || s.groupDim) return normalizeDims(s)
  return normalizeDims({ tabDim: 'device', groupDim: s.groupMode === 'engine' ? 'engine' : 'status' })
}
const steppedAside = cur => cur?.groupPicked !== true && cur?.tabDim === DEFAULT_DIMS.groupDim && cur?.groupDim === firstDimBeside(cur.tabDim)
export const withTabDim = (cur, tabDim, skin) => {
  const next = normalizeDims({ ...cur, ...(steppedAside(cur) && { groupDim: DEFAULT_DIMS.groupDim }), tabDim, skin, groupPicked: false })
  return cur?.groupPicked === true ? { ...next, groupPicked: true } : next
}
export const ROSTER_KEYS = Object.freeze(['tabDim', 'groupDim', 'sortBy', 'rowLine', 'groupOrder'])
export function rosterPick(cur, key, value, { skin } = {}) {
  if (key === 'tabDim') return withTabDim(cur, value, skin)
  if (key === 'groupDim') return withGroupDim(cur, value, skin)
  if (key === 'sortBy') return { sortBy: normalizeSortBy(value) }
  if (key === 'rowLine') return { rowLine: normalizeRowLine(value) }
  if (key === 'groupOrder') return { groupOrder: Array.isArray(value) ? value.filter(v => typeof v === 'string') : [] }
  return {}
}
const RESET_VALUE = { tabDim: DEFAULT_DIMS.tabDim, groupDim: '', sortBy: DEFAULT_SORT_BY, rowLine: '' }
export const rosterResetPicks = keys => ROSTER_KEYS.filter(k => k === 'groupOrder' || keys.includes(k)).map(k => ({ key: k, value: k === 'groupOrder' ? [] : RESET_VALUE[k] }))
const rosterShape = (d, skin, narrow) => JSON.stringify([d.tabDim, narrow ? shownGroupDim({ narrow, skin, tabDim: d.tabDim, groupDim: d.groupDim, groupPicked: d.groupPicked }) : d.groupPicked === true ? d.groupDim : normalizeDims({ tabDim: d.tabDim, groupDim: d.groupDim, skin }).groupDim, d.groupPicked === true, normalizeSortBy(d.sortBy), normalizeRowLine(d.rowLine), uniqueStrings(d.groupOrder)])
export const rosterAtDefault = (cur, keys, { skin, narrow } = {}) => rosterShape(rosterResetPicks(keys).reduce((d, p) => ({ ...d, ...rosterPick(d, p.key, p.value, { skin }) }), cur ?? {}), skin, narrow) === rosterShape(cur ?? {}, skin, narrow)
export const DEVICES_GROUP_KEY = 'device:*'
const groupRankOf = (rank, g) => rank.get(g.key) ?? (g.kind === 'device' ? rank.get(DEVICES_GROUP_KEY) : undefined)
const fullOrder = groupOrder => {
  const out = uniqueStrings(groupOrder)
  return out.length && !out.includes(UNREAD_GROUP_KEY) ? [UNREAD_GROUP_KEY, ...out] : out
}
export const placeGroups = (groups, groupOrder) => {
  if (groups.some(g => g.kind === PROJECT_DIM)) return groups
  const rank = new Map(uniqueStrings(groupOrder).map((k, i) => [k, i]))
  const fixed = [], lead = [], runs = []
  for (const g of groups) {
    const r = groupRankOf(rank, g)
    if (PENDING_GROUP_KEYS.includes(g.key)) fixed.push(g)
    else if (r !== undefined) runs.push({ r, gs: [g] })
    else if (runs.length) runs.at(-1).gs.push(g)
    else lead.push(g)
  }
  const atUnread = rank.get(UNREAD_GROUP_KEY)
  if (lead.length && atUnread !== undefined) runs.push({ r: atUnread, gs: lead.splice(0) })
  return [...fixed, ...lead, ...runs.sort((a, b) => a.r - b.r).flatMap(x => x.gs)]
}
const projectOrderRows = projects => (projects?.list ?? []).map(p => ({ key: projectGroupKey(p.id), label: p.name }))
const dimOrderRows = groupDim => (groupDim === 'status' ? STATUS_GROUP_LEVELS.filter(([k]) => !PENDING_GROUP_KEYS.includes(`status:${k}`)).map(([k, label]) => ({ key: `status:${k}`, label }))
  : groupDim === 'engine' ? ENGINE_GROUP_KEYS.map(k => ({ key: `engine:${k}`, label: engineLabel(k) }))
    : groupDim === 'device' ? [{ key: DEVICES_GROUP_KEY, label: '各設備' }]
      : groupDim === NO_DIM ? [{ key: NO_DIM, label: '全部夥伴' }] : [])
export const groupOrderRows = (groupDim, groupOrder, { rooms = false, projects = null } = {}) => (groupDim === PROJECT_DIM ? projectOrderRows(projects) : placeGroups([
  ...(groupDim === 'status' ? [{ key: UNREAD_GROUP_KEY, label: UNREAD_GROUP_LABEL }] : []),
  ...(rooms ? [{ key: ROOM_GROUP_KEY, label: ROOM_GROUP_LABEL }] : []),
  ...applyGroupOrder(dimOrderRows(groupDim), groupOrder),
  { key: ARCHIVE_GROUP_KEY, label: ARCHIVE_GROUP_LABEL },
], groupOrder))
export const moveGroupOrder = (groupDim, groupOrder, key, dir, opts = {}) => {
  const keys = groupOrderRows(groupDim, groupOrder, opts).map(r => r.key)
  const i = keys.indexOf(key), j = i + dir
  if (i >= 0 && j >= 0 && j < keys.length) [keys[i], keys[j]] = [keys[j], keys[i]]
  const full = fullOrder(groupOrder), queue = [...keys]
  const out = [...full.map(k => (keys.includes(k) ? queue.shift() : k)), ...queue]
  if (keys.includes(ROOM_GROUP_KEY) || !full.includes(ROOM_GROUP_KEY)) return out
  const prev = full.slice(0, full.indexOf(ROOM_GROUP_KEY)).findLast(k => keys.includes(k))
  const rest = out.filter(k => k !== ROOM_GROUP_KEY)
  rest.splice(prev ? rest.indexOf(prev) + 1 : 0, 0, ROOM_GROUP_KEY)
  return rest
}
export const dimsToSave = (cur = {}) => ({ tabDim: cur.tabDim, groupDim: cur.groupDim, groupOrder: uniqueStrings(cur.groupOrder), groupPicked: cur.groupPicked === true, sortBy: normalizeSortBy(cur.sortBy), rowLine: normalizeRowLine(cur.rowLine) })

const online = f => f.status !== 'offline'
const sumTab = (t, friends) => { for (const f of friends) { t.total++; if (online(f)) t.online++; if (!isArchived(f)) t.unread += f.unread || 0 } return t }

export function pageTabs(friends, dim, { selfNode, selfName = '', nodeNames = null, nodeOrder = [], deviceOrder = [], shown = [], removed = [], max = DEVICE_TAB_MAX, cloudOnline = [], hideEmptySelf = false, rooms = [] } = {}) {
  let all, hidden = []
  const seen = friends
  if (dim !== 'device') friends = withoutRemoved(withoutAsn(friends), removed, { selfNode })
  if (dim === NO_DIM) {
    all = [sumTab({ key: 'all', label: '全部', short: '', dot: '', unread: 0, online: 0, total: 0 }, friends)]
  } else if (dim === 'status') {
    friends = [...friends, ...rooms]
    all = STATUS_LIST.map(([key, label]) => sumTab({ key, label, short: '', dot: key, unread: 0, online: 0, total: 0 }, friends.filter(f => levelOf(f) === key)))
  } else if (dim === 'engine') {
    const by = new Map()
    for (const f of friends) { const k = displayVendorKey(f); if (!by.has(k)) by.set(k, []); by.get(k).push(f) }
    all = [...by.keys()].sort((a, b) => engineRank(a) - engineRank(b) || a.localeCompare(b))
      .map(k => sumTab({ key: k, label: engineLabel(k), short: '', vendorKey: k, dot: '', unread: 0, online: 0, total: 0 }, by.get(k)))
  } else {
    const dt = deviceTabs(seen, { selfNode, selfName, nodeNames, nodeOrder, deviceOrder, shown, removed, max, cloudOnline })
    all = dt.all.map(t => ({ ...t, dot: '' }))
    hidden = dt.hidden
  }
  all = all.map(t => ({ ...t, empty: t.total === 0 && !(dim === 'device' && t.key === selfNode) }))
  if (hideEmptySelf && dim === 'device' && all.length > 1) all = all.filter(t => t.key !== selfNode || t.total > 0)
  if (all.length <= max) return { all, visible: all, more: [], hidden }
  return { all, visible: all.slice(0, max - 1), more: all.slice(max - 1), hidden }
}

export function pageItems(friends, dim, key, match = () => true, cmp = null) {
  const of = f => (dim === 'status' ? levelOf(f) : dim === 'engine' ? displayVendorKey(f) : (f.node ?? ''))
  const here = f => key === null || (f.roomRow && dim !== 'status') || of(f) === key
  return friends.filter(f => !isAsnWindow(f) && here(f) && match(f)).sort(cmp ?? ((a, b) => activityRank(levelOf(a)) - activityRank(levelOf(b)) || byName(a.nick, b.nick)))
}

export function groupItems(items, groupDim, { selfNode, selfName = '', nodeNames = null, deviceOrder = [], groupOrder = [], cmp = null, projects = null } = {}) {
  if (groupDim === PROJECT_DIM) return projectGroups(items, projects)
  if (groupDim === NO_DIM) return items.length ? [{ key: NO_DIM, kind: NO_DIM, label: '', items: [...items].sort(needsYouFirst) }] : []
  if (groupDim === 'device') {
    const by = new Map(), noName = new Set()
    const nameOf = (k, f) => (k === selfNode && selfName) || deviceNameOf(k, { nodeNames, fallback: f.device })
    for (const f of items) {
      const k = f.node ?? ''
      if (!by.has(k)) {
        const n = nameOf(k, f)
        if (!n) noName.add(k)
        by.set(k, { key: `device:${k}`, kind: 'device', node: k, label: n || unnamedLabelOf(k, { friends: [f] }), items: [] })
      }
      const g = by.get(k)
      if (noName.has(k)) { const n = nameOf(k, f); if (n) { g.label = n; noName.delete(k) } }
      g.items.push(f)
    }
    const byLabel = [...by.values()].sort((a, b) => (b.node === selfNode) - (a.node === selfNode) || byName(a.label, b.label))
    for (const g of byLabel) g.items.sort(needsYouFirst)
    return applyGroupOrder(applyDeviceOrder(byLabel.map(g => ({ key: g.node, g })), { selfNode, deviceOrder }).map(x => x.g), groupOrder)
  }
  return applyGroupOrder(groupInDevice(items, groupDim, cmp), groupOrder)
}
