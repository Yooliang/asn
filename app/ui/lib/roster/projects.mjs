import { isChatKey } from '../partner-id.mjs'
import { visibleName } from '../partner/partner-name.mjs'
import { isPositive, oldestGone, trimmed, uniqueStrings } from '../core/value.mjs'

export const MAX_PROJECTS = 30
export const MAX_PROJECT_CHATS = 300
export const MAX_PROJECT_NAME = 20
export const MAX_PROJECT_REMOVED = 100
export const MAX_PROJECT_LEFT = 100
export const NO_PROJECT = ''
export const NO_PROJECT_LABEL = '未分類'
export const EMPTY_PROJECTS = Object.freeze({ projects: Object.freeze([]), removed: Object.freeze([]), members: Object.freeze([]), rev: 0 })

export const PROJECT_NAME_EMPTY_TEXT = '請輸入專案名字。'
export const PROJECT_NAME_LONG_TEXT = `專案名字最多 ${MAX_PROJECT_NAME} 個字。`
export const PROJECT_NAME_TAKEN_TEXT = '已經有同名的專案，換個名字。'
export const PROJECT_FULL_TEXT = `最多只能有 ${MAX_PROJECTS} 個專案，請先刪掉一些再新增。`
export const PROJECT_CHATS_FULL_TEXT = `最多只能把 ${MAX_PROJECT_CHATS} 個對話放進專案，請先移出一些。`
export const PROJECT_GONE_TEXT = '找不到這個專案，可能在別台刪掉了。'
export const PROJECT_CHAT_BAD_TEXT = '這個對話放不進專案。'

const ID_RE = /^[a-z0-9]{6,16}$/
const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'
export const isProjectChat = key => isChatKey(key) && !key.startsWith('notice:') && !key.includes('/proc:')
const isId = v => typeof v === 'string' && ID_RE.test(v)
const revOf = v => (Number.isInteger(v) && v >= 0 ? v : 0)
const listOf = v => (Array.isArray(v) ? v : [])
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

export const newProjectId = (random = n => globalThis.crypto.getRandomValues(new Uint8Array(n))) => [...random(10)].map(b => ID_CHARS[b % ID_CHARS.length]).join('')
export const cleanProjectName = raw => visibleName(trimmed(raw).replace(/\p{Cc}/gu, '').replace(/\s+/g, ' '))
const nameLength = name => Array.from(name).length
const nameKey = name => name.normalize('NFKC').toLowerCase()

const newerProject = (a, b) => b.at - a.at || byText(a.name, b.name)
const olderBorn = (a, b) => a.born - b.born || byText(a.id, b.id)

function projectEntry(raw) {
  const name = cleanProjectName(raw?.name)
  if (!isId(raw?.id) || !name || !isPositive(raw.at)) return null
  const at = Math.floor(raw.at)
  return { id: raw.id, name: Array.from(name).slice(0, MAX_PROJECT_NAME).join('').trim(), born: isPositive(raw.born) ? Math.min(Math.floor(raw.born), at) : at, at }
}

function removedEntry(raw) {
  if (!isId(raw?.id) || !isPositive(raw.at)) return null
  return { id: raw.id, at: Math.floor(raw.at), ...(isId(raw.into) && raw.into !== raw.id && { into: raw.into }) }
}

function memberEntry(raw) {
  const project = raw?.project === NO_PROJECT || isId(raw?.project) ? raw.project : null
  if (project === null || !isProjectChat(raw.chat) || !isPositive(raw.at)) return null
  return { chat: raw.chat, project, at: Math.floor(raw.at) }
}

function foldProjects(list) {
  const by = new Map()
  for (const raw of listOf(list)) {
    const e = projectEntry(raw)
    if (!e) continue
    const old = by.get(e.id)
    const pick = !old || newerProject(old, e) > 0 ? e : old
    by.set(e.id, { ...pick, born: Math.min(e.born, old?.born ?? e.born) })
  }
  return by
}

function foldRemoved(list) {
  const by = new Map()
  for (const raw of listOf(list)) {
    const e = removedEntry(raw)
    if (!e) continue
    const old = by.get(e.id)
    if (!old) { by.set(e.id, e); continue }
    const final = [old, e].filter(x => !x.into)
    by.set(e.id, final.length ? { id: e.id, at: Math.max(...final.map(x => x.at)) } : [old, e].sort((a, b) => b.at - a.at || byText(a.into, b.into))[0])
  }
  return by
}

function foldMembers(list, landing) {
  const by = new Map()
  for (const raw of listOf(list)) {
    const e = memberEntry(raw)
    if (!e) continue
    const next = { ...e, project: landing(e.project) }
    const old = by.get(e.chat)
    if (!old || next.at > old.at || (next.at === old.at && byText(next.project, old.project) > 0)) by.set(e.chat, next)
  }
  return [...by.values()]
}

function joinSameName(projects, removed) {
  const keeper = new Map()
  for (const p of [...projects.values()].sort(olderBorn)) {
    const k = nameKey(p.name), kept = keeper.get(k)
    if (!kept) { keeper.set(k, p); continue }
    projects.delete(p.id)
    removed.set(p.id, { id: p.id, at: Math.max(p.at, kept.at), into: kept.id })
  }
}

function settleProjects(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const projects = foldProjects(src.projects)
  const removed = foldRemoved(src.removed)
  for (const id of removed.keys()) projects.delete(id)
  joinSameName(projects, removed)
  const live = [...projects.values()].sort(olderBorn)
  const kept = live.slice(0, MAX_PROJECTS)
  const has = new Set(kept.map(p => p.id))
  const landing = id => {
    const seen = new Set()
    let at = id
    while (removed.get(at)?.into && !seen.has(at)) { seen.add(at); at = removed.get(at).into }
    return has.has(at) ? at : NO_PROJECT
  }
  const members = foldMembers(src.members, landing).sort((a, b) => b.at - a.at || byText(a.chat, b.chat))
  const placed = members.filter(m => m.project !== NO_PROJECT)
  const left = members.filter(m => m.project === NO_PROJECT)
  const state = {
    projects: kept,
    removed: [...removed.values()].sort((a, b) => b.at - a.at || byText(a.id, b.id)).slice(0, MAX_PROJECT_REMOVED),
    members: [...placed.slice(0, MAX_PROJECT_CHATS), ...left.slice(0, MAX_PROJECT_LEFT)],
    rev: revOf(src.rev),
  }
  return { state, over: { projects: live.length - kept.length, chats: Math.max(0, placed.length - MAX_PROJECT_CHATS) } }
}

export const normalizeProjects = raw => settleProjects(raw).state

export function mergeProjects(a, b) {
  const x = normalizeProjects(a), y = normalizeProjects(b)
  return settleProjects({
    projects: [...x.projects, ...y.projects],
    removed: [...x.removed, ...y.removed],
    members: [...x.members, ...y.members],
    rev: Math.max(x.rev, y.rev) + 1,
  })
}

export const projectOverText = over => {
  const parts = [...(over?.projects > 0 ? [`${over.projects} 個專案`] : []), ...(over?.chats > 0 ? [`${over.chats} 個對話的專案歸屬`] : [])]
  return parts.length ? `幾台設備的專案合起來超過上限，${parts.join('和')}沒有留下，那些對話回到「${NO_PROJECT_LABEL}」。` : ''
}

export const chatProjects = state => new Map(listOf(state?.members).filter(m => m.project !== NO_PROJECT).map(m => [m.chat, m.project]))
export const projectOf = (state, chat) => listOf(state?.members).find(m => m.chat === chat)?.project ?? NO_PROJECT
export const projectName = (state, id) => listOf(state?.projects).find(p => p.id === id)?.name ?? ''
export const projectChatCount = (state, id, onList = () => true) => listOf(state?.members).filter(m => m.project === id && onList(m.chat)).length

export function projectNameProblem(state, raw, selfId = '') {
  const name = cleanProjectName(raw)
  if (!name) return PROJECT_NAME_EMPTY_TEXT
  if (nameLength(name) > MAX_PROJECT_NAME) return PROJECT_NAME_LONG_TEXT
  const key = nameKey(name)
  return listOf(state?.projects).some(p => p.id !== selfId && nameKey(p.name) === key) ? PROJECT_NAME_TAKEN_TEXT : ''
}

const after = (at, old = 0) => Math.max(isPositive(at) ? Math.floor(at) : Date.now(), old + 1)
const refuse = (state, text) => ({ ok: false, state, text })
const accept = (cur, next) => ({ ok: true, state: normalizeProjects({ ...cur, ...next, rev: cur.rev + 1 }), text: '' })

export function addProject(state, rawName, { at = Date.now(), id = newProjectId() } = {}) {
  const cur = normalizeProjects(state)
  const problem = projectNameProblem(cur, rawName)
  if (problem) return refuse(cur, problem)
  if (cur.projects.length >= MAX_PROJECTS) return refuse(cur, PROJECT_FULL_TEXT)
  const when = after(at)
  return { ...accept(cur, { projects: [...cur.projects, { id, name: cleanProjectName(rawName), born: when, at: when }] }), id }
}

export function renameProject(state, id, rawName, at = Date.now()) {
  const cur = normalizeProjects(state)
  const old = cur.projects.find(p => p.id === id)
  if (!old) return refuse(cur, PROJECT_GONE_TEXT)
  const problem = projectNameProblem(cur, rawName, id)
  if (problem) return refuse(cur, problem)
  const name = cleanProjectName(rawName)
  return accept(cur, { projects: cur.projects.map(p => (p.id === id ? { ...p, name, at: after(at, p.at) } : p)) })
}

export function removeProject(state, id, at = Date.now()) {
  const cur = normalizeProjects(state)
  const old = cur.projects.find(p => p.id === id)
  if (!old) return refuse(cur, PROJECT_GONE_TEXT)
  return accept(cur, { projects: cur.projects.filter(p => p.id !== id), removed: [...cur.removed, { id, at: after(at, old.at) }] })
}

export function moveToProject(state, chat, id, at = Date.now(), gone = null) {
  const cur = normalizeProjects(state)
  if (!isProjectChat(chat)) return refuse(cur, PROJECT_CHAT_BAD_TEXT)
  if (id !== NO_PROJECT && !cur.projects.some(p => p.id === id)) return refuse(cur, PROJECT_GONE_TEXT)
  const old = cur.members.find(m => m.chat === chat)
  if ((old?.project ?? NO_PROJECT) === id) return { ok: true, state: cur, text: '' }
  const over = id !== NO_PROJECT && !old?.project ? chatProjects(cur).size + 1 - MAX_PROJECT_CHATS : 0
  const out = oldestGone(cur.members.filter(m => m.project !== NO_PROJECT), m => gone?.(m.chat), over)
  if (out.length < over) return refuse(cur, PROJECT_CHATS_FULL_TEXT)
  const members = cur.members.map(m => (out.includes(m) ? { ...m, project: NO_PROJECT, at: after(at, m.at) } : m))
  return accept(cur, { members: [...members.filter(m => m.chat !== chat), { chat, project: id, at: after(at, old?.at) }] })
}

export const orderedProjects = (state, order) => {
  const rank = new Map(uniqueStrings(order).map((k, i) => [k, i]))
  return listOf(state?.projects).map((p, i) => ({ p, r: rank.get(p.id) ?? rank.size + i })).sort((a, b) => a.r - b.r).map(x => x.p)
}

export const moveProjectOrder = (list, id, dir) => {
  const ids = list.map(p => p.id)
  const i = ids.indexOf(id), j = i + dir
  if (i >= 0 && j >= 0 && j < ids.length) [ids[i], ids[j]] = [ids[j], ids[i]]
  return ids
}

export const projectView = (state, order) => {
  const at = chatProjects(state)
  return { list: orderedProjects(state, order), of: chat => at.get(chat) ?? NO_PROJECT }
}

export const NEW_PROJECT_KEY = '+'
export const projectChoices = (view, chat) => {
  const cur = view.of(chat)
  return [
    ...view.list.map(p => ({ key: p.id, label: p.name, checked: p.id === cur })),
    { key: NO_PROJECT, label: NO_PROJECT_LABEL, checked: cur === NO_PROJECT },
  ]
}
export const removeProjectText = (name, count) => `刪掉專案「${name}」？${count ? `裡面的 ${count} 個對話會回到「${NO_PROJECT_LABEL}」，` : ''}對話與往來記錄都不會動。`
