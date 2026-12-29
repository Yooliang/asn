import {
  NEW_PROJECT_KEY, addProject, moveToProject, projectChatCount, projectChoices, projectName, removeProject, renameProject
} from './projects.mjs'

export const PROJECT_MOVE_LABEL = '移到專案'
export const PROJECT_NEW_LABEL = '新增專案…'
export const PROJECT_HEAD_ITEMS = Object.freeze([{ key: 'rename', label: '改名…' }, { key: 'remove', label: '刪除…' }])

export function createProjectMenu({ vue: { computed, reactive, ref }, projects, view, fail, onList = () => undefined, gone = () => null }) {
  const menu = ref(null)
  const dlg = reactive({ open: false, kind: 'add', id: '', chat: '', name: '', count: 0, error: '' })
  const items = computed(() => {
    const m = menu.value
    if (!m) return []
    return m.project ? PROJECT_HEAD_ITEMS : [...projectChoices(view.value, m.chat), { key: NEW_PROJECT_KEY, label: PROJECT_NEW_LABEL }]
  })
  const openPick = (chat, at) => { menu.value = { chat, project: '', title: PROJECT_MOVE_LABEL, at: { x: at.x, y: at.y } } }
  const openHead = (id, e) => { menu.value = { chat: '', project: id, title: projectName(projects.value, id), at: { x: e?.clientX ?? 0, y: e?.clientY ?? 0 } } }
  const closeMenu = () => { menu.value = null }
  const keep = r => { if (r.ok) projects.value = r.state; return r }
  const place = (chat, id) => { const r = keep(moveToProject(projects.value, chat, id, Date.now(), gone())); if (!r.ok) fail(r.text) }
  const openDlg = d => Object.assign(dlg, { open: true, id: '', chat: '', name: '', count: 0, error: '', ...d })
  const closeBox = () => { dlg.open = false }
  const openAdd = () => openDlg({ kind: 'add' })
  function pick(key) {
    const m = menu.value
    closeMenu()
    if (!m) return
    if (m.project) openDlg({ kind: key, id: m.project, name: projectName(projects.value, m.project), count: projectChatCount(projects.value, m.project, onList()) })
    else if (key === NEW_PROJECT_KEY) openDlg({ kind: 'add', chat: m.chat })
    else place(m.chat, key)
  }
  function submit() {
    const { kind, id, chat, name } = dlg
    const now = projects.value
    const r = keep(kind === 'add' ? addProject(now, name) : kind === 'rename' ? renameProject(now, id, name) : removeProject(now, id))
    if (!r.ok) { dlg.error = r.text; return }
    if (kind === 'add' && !chat) { Object.assign(dlg, { kind: 'added', name: projectName(projects.value, r.id), error: '' }); return }
    closeBox()
    if (kind === 'add') place(chat, r.id)
  }
  return { menu, dlg, items, openPick, openHead, openAdd, closeMenu, closeBox, pick, submit }
}
