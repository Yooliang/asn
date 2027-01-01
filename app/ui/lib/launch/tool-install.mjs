import { launchInstallOn } from '../core/flags.mjs'
import { t } from '../i18n/t.mjs'
import { errorString as errText, plainChineseError } from '../notice/plain-errors.mjs'
import { MODEL_CATALOG } from './model-catalog.mjs'

export const TOOL_INSTALL_TEXT = Object.freeze({
  get install() { return t('install.go_install') },
  get update() { return t('install.go_update') },
  confirmInstall: name => t('install.ask_install', { name }),
  confirmUpdate: name => t('install.ask_update', { name }),
  confirmNpmInstall: name => t('install.ask_npm_install', { name }),
  confirmNpmUpdate: name => t('install.ask_npm_update', { name }),
  get yesInstall() { return t('install.yes_install') },
  get yesUpdate() { return t('install.yes_update') },
  get no() { return t('login.other_no') },
  runningInstall: name => t('install.running_install', { name }),
  runningUpdate: name => t('install.running_update', { name }),
  doneInstall: name => t('install.done_install', { name }),
  doneUpdate: name => t('install.done_update', { name }),
  get doneLogin() { return t('install.done_login') },
  doneManualLogin: name => t('install.done_manual_login', { name }),
  failInstall: name => t('install.fail_install', { name }),
  failUpdate: name => t('install.fail_update', { name }),
  failWhy: (upd, name, why) => (upd ? t('install.fail_update_why', { name, why }) : t('install.fail_install_why', { name, why })),
  busyOther: name => t('install.working_on', { name }),
  notOurs: name => t('install.not_ours', { name }),
})

export const installToolName = toolId => MODEL_CATALOG.find(m => (m.toolId ?? m.id) === toolId)?.label ?? String(toolId ?? '')

const MANUAL = Object.freeze({ claude: () => t('install.manual_claude'), codex: () => t('install.manual_codex'), agy: () => t('install.manual_agy'), pi: () => t('install.manual_pi'), mcode: () => t('install.manual_minimax'), grok: () => t('install.manual_grok') })
const BY_NPM = Object.freeze(['pi', 'mcode', 'grok'])
export const manualInstallHint = toolId => (Object.hasOwn(MANUAL, toolId) && !launchInstallOn(toolId) ? MANUAL[toolId]() : '')

export function installBtnKind({ enabled, toolId, installAvail, updateAvail, installed, status } = {}) {
  if ((enabled ?? launchInstallOn(toolId)) !== true || installAvail !== true) return null
  if (installed === false) return 'install'
  if (installed === true && updateAvail === true && status?.version_state === 'behind' && status.latest) return 'update'
  return null
}

const askText = (T, toolId, upd) => BY_NPM.includes(toolId) ? (upd ? T.confirmNpmUpdate : T.confirmNpmInstall) : (upd ? T.confirmUpdate : T.confirmInstall)

export function installRowView({ enabled, toolId, installAvail, updateAvail, installed, status, ui = {} } = {}) {
  const on = enabled ?? launchInstallOn(toolId)
  if (on !== true || installAvail !== true) return null
  const T = TOOL_INSTALL_TEXT
  const name = installToolName(toolId)
  const mine = ui.toolId === toolId
  const stage = mine ? ui.stage ?? 'idle' : 'idle'
  const live = installBtnKind({ enabled: on, toolId, installAvail, updateAvail, installed, status })
  const kind = stage === 'idle' ? live : (ui.kind ?? null)
  const foreign = installed === true && updateAvail !== true && status?.version_state === 'behind'
  if (!kind && !foreign) return null
  const upd = kind === 'update'
  const blocked = !mine && ui.stage === 'running'
  return {
    toolId,
    kind,
    label: (live ?? kind) === 'update' ? T.update : T.install,
    showButton: (stage === 'idle' || stage === 'done') && live !== null,
    blocked,
    note: kind ? (blocked ? T.busyOther(installToolName(ui.toolId)) : '') : T.notOurs(name),
    liveKind: live,
    confirm: stage === 'confirm' ? { text: askText(T, toolId, upd)(name), yes: upd ? T.yesUpdate : T.yesInstall, no: T.no } : null,
    running: stage === 'running' ? (upd ? T.runningUpdate : T.runningInstall)(name) : '',
    result: stage === 'done' ? { ok: ui.ok === true, text: ui.text ?? '' } : null,
  }
}

export function createToolInstall({ reactive, install, refresh = async () => {}, log = () => {} }) {
  const s = reactive({ stage: 'idle', toolId: '', kind: null, ok: null, text: '' })
  const ask = ({ toolId = '', kind } = {}) => {
    if (s.stage === 'running' || !toolId || (kind !== 'install' && kind !== 'update')) return
    s.toolId = toolId; s.kind = kind; s.ok = null; s.text = ''; s.stage = 'confirm'
  }
  const decline = () => { if (s.stage === 'confirm') { s.stage = 'idle'; s.toolId = ''; s.kind = null } }
  const confirm = async () => {
    if (s.stage !== 'confirm') return
    const { toolId } = s
    const T = TOOL_INSTALL_TEXT
    const name = installToolName(toolId)
    const upd = s.kind === 'update'
    const fail = e => {
      const why = plainChineseError(e, '')
      s.ok = false
      s.text = why ? T.failWhy(upd, name, why) : (upd ? T.failUpdate : T.failInstall)(name)
    }
    s.stage = 'running'
    try {
      const r = await install(toolId)
      if (r?.ok === true) {
        s.ok = true
        s.text = BY_NPM.includes(toolId) && r.message ? r.message : (upd ? T.doneUpdate : T.doneInstall)(name) + (r.opened_login === true ? T.doneLogin : r.login_manual === true ? T.doneManualLogin(name) : '')
      } else {
        fail(r?.message)
        log(`${toolId} 安裝／更新沒有成功`, r?.message ?? '')
      }
    } catch (e) {
      fail(e)
      log(`${toolId} 安裝／更新呼叫失敗`, errText(e))
    }
    s.stage = 'done'
    try { await refresh() } catch (e) { log('安裝後重查狀態失敗', errText(e)) }
  }
  const clear = () => { if (s.stage === 'done') { s.stage = 'idle'; s.toolId = ''; s.kind = null; s.ok = null; s.text = '' } }
  return { state: s, ask, decline, confirm, clear }
}
