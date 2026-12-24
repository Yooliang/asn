import { notify } from '../../lib/notice/notify.mjs'
import { createProjectMenu } from '../../lib/roster/project-menu.mjs'
import { computed, reactive, ref } from './boot.mjs'
import { projects, projectsShown } from './startup-prefs.mjs'

export const {
  menu: projectMenu, dlg: projectDlg, items: projectMenuItems, openPick: openProjectPick, openHead: openProjectHead,
  closeMenu: closeProjectMenu, closeBox: closeProjectDlg, pick: pickProjectMenu, submit: submitProjectDlg,
} = createProjectMenu({ vue: { computed, reactive, ref }, projects, view: projectsShown, fail: text => notify('page_failed', { text }) })
