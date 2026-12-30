import { launchInstallOn } from '../core/flags.mjs'
import { errorString as errText, plainChineseError } from '../notice/plain-errors.mjs'
import { MODEL_CATALOG } from './model-catalog.mjs'

const again = (what, name) => `這次沒有${what} ${name}，可以再按一次；原因已記在記錄裡。`
export const TOOL_INSTALL_TEXT = Object.freeze({
  install: '進行安裝',
  update: '進行更新',
  confirmInstall: name => `要在這台電腦安裝 ${name} 嗎？ASN 會下載 ${name} 的官方檔案，驗過數位簽章才安裝；裝好後會開一個終端機視窗讓你登入。`,
  confirmUpdate: name => `要把這台電腦的 ${name} 更新到最新版嗎？ASN 會下載 ${name} 的官方檔案，驗過數位簽章才安裝；完成後若還沒登入（或查不到登入狀態），會開一個終端機視窗讓你登入，已經登入就不開。`,
  yesInstall: '同意並安裝',
  yesUpdate: '同意並更新',
  no: '先不要',
  runningInstall: name => `正在安裝 ${name}，請稍候…`,
  runningUpdate: name => `正在更新 ${name}，請稍候…`,
  doneInstall: name => `${name} 已安裝完成。`,
  doneUpdate: name => `${name} 已更新完成。`,
  doneLogin: '請在剛開啟的終端機視窗登入。',
  doneManualLogin: name => `登入終端機沒有開起來，請自己開終端機登入 ${name}。`,
  failInstall: name => again('裝好', name),
  failUpdate: name => again('更新好', name),
  failWhy: (upd, name, why) => `這次沒有${upd ? '更新' : '裝'}好 ${name}：${why}`,
  busyOther: name => `正在處理 ${name}，好了才能按。`,
  notOurs: name => `這台的 ${name} 不是 ASN 裝的，請用原本安裝的方式更新。`,
})

export const installToolName = toolId => MODEL_CATALOG.find(m => (m.toolId ?? m.id) === toolId)?.label ?? String(toolId ?? '')

export function installBtnKind({ enabled, toolId, installAvail, updateAvail, installed, status } = {}) {
  if ((enabled ?? launchInstallOn(toolId)) !== true || installAvail !== true) return null
  if (installed === false) return 'install'
  if (installed === true && updateAvail === true && status?.version_state === 'behind' && status.latest) return 'update'
  return null
}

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
    confirm: stage === 'confirm' ? { text: (upd ? T.confirmUpdate : T.confirmInstall)(name), yes: upd ? T.yesUpdate : T.yesInstall, no: T.no } : null,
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
        s.text = (upd ? T.doneUpdate : T.doneInstall)(name) + (r.opened_login === true ? T.doneLogin : r.login_manual === true ? T.doneManualLogin(name) : '')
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
