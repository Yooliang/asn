import { EMPTY_PROJECTS, mergeProjects, normalizeProjects, projectOverText } from './projects.mjs'
import { createMergeSync } from '../core/merge-sync.mjs'

export const PROJECTS_TOO_BIG_TEXT = '專案資料太多，請先刪掉一些專案。'

const byKey = key => (a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0)
export const canonProjects = s => {
  const n = normalizeProjects(s)
  return JSON.stringify([
    [...n.projects].sort(byKey('id')).map(p => [p.id, p.name, p.born, p.at]),
    [...n.removed].sort(byKey('id')).map(r => [r.id, r.at, r.into ?? '']),
    [...n.members].sort(byKey('chat')).map(m => [m.chat, m.project, m.at]),
  ])
}

export function createProjectsSync({ getProjects, setProjects, getOwner, setOwner, api, onText = () => {}, ...o }) {
  let seen = null, over = null, refused = ''
  const keep = r => { if (r?.projects) seen = r.projects; return r }
  const kind = {
    field: 'projects',
    normalize: normalizeProjects,
    merge: (a, b) => { const r = mergeProjects(a, b); over = r.over; return r.state },
    canon: canonProjects,
    isEmpty: n => !n.projects.length && !n.removed.length && !n.members.length,
    toBody: (n, rev) => ({ projects: n.projects, removed: n.removed, members: n.members, rev }),
  }
  const wired = {
    async get() {
      const r = await api.get(seen?.at ?? null)
      if (typeof r?.owner !== 'string' || !r.owner) return keep(r)
      const before = getOwner()
      setOwner(r.owner)
      if (before && before !== r.owner) {
        setProjects(normalizeProjects(EMPTY_PROJECTS))
        seen = null
        refused = ''
        return r.same ? keep(await api.get(null)) : keep(r)
      }
      return r.same && seen ? { projects: seen } : keep(r)
    },
    async set(body) {
      const c = canonProjects(body)
      if (c === refused) return { too_large: true }
      const r = keep(await api.set(body))
      if (r?.too_large) { refused = c; onText(PROJECTS_TOO_BIG_TEXT) } else if (r?.projects) refused = ''
      return r
    },
  }
  const onResult = r => {
    const text = r.state ? projectOverText(over) : ''
    over = null
    if (text) onText(text)
  }
  return createMergeSync({ ...o, kind, api: wired, onResult, getLocal: getProjects, setLocal: setProjects })
}
