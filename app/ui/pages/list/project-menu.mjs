import { notify } from '../../lib/notice/notify.mjs'
import { createProjectMenu } from '../../lib/roster/project-menu.mjs'
import { AsnProjectDlg, AsnProjectMenu } from '../../parts/project-dialogs.mjs'
import { computed, reactive, ref } from './boot.mjs'
import { chatGone, chatOnList } from './core-roster.mjs'
import { projects, projectsShown } from './startup-prefs.mjs'

export { PROJECT_MOVE_LABEL, PROJECT_NEW_LABEL } from '../../lib/roster/project-menu.mjs'
export { isProjectChat } from '../../lib/roster/projects.mjs'

export const {
  menu: projectMenu, dlg: projectDlg, items: projectMenuItems, openPick: openProjectPick, openHead: openProjectHead, openAdd: openProjectAdd,
  closeMenu: closeProjectMenu, closeBox: closeProjectDlg, pick: pickProjectMenu, submit: submitProjectDlg,
} = createProjectMenu({ vue: { computed, reactive, ref }, projects, view: projectsShown, onList: chatOnList, gone: chatGone, fail: text => notify('page_failed', { text }) })

export const addProjectParts = app => {
  app.component('asn-project-menu', AsnProjectMenu)
  app.component('asn-project-dlg', AsnProjectDlg)
}
