import { LAUNCH_INSTALL_BTN } from '../core/flags.mjs'
import { t } from '../i18n/t.mjs'
import { errorString as errText } from '../notice/plain-errors.mjs'
export const TOOL_INSTALL_TEXT = Object.freeze({
  install: '進行安裝',
  update: '進行更新',
  confirmInstall: '要在這台電腦安裝 Claude 嗎？ASN 會下載 Claude 的官方安裝程式，驗過數位簽章才執行；裝好後會開一個終端機視窗讓你登入。',
  confirmUpdate: '要把這台電腦的 Claude 更新到最新版嗎？ASN 會下載 Claude 的官方安裝程式，驗過數位簽章才執行；完成後若還沒登入（或查不到登入狀態），會開一個終端機視窗讓你登入，已經登入就不開。',
  yesInstall: '同意並安裝',
  yesUpdate: '同意並更新',
  no: '先不要',
  runningInstall: '正在安裝 Claude，請稍候…',
  runningUpdate: '正在更新 Claude，請稍候…',
  doneInstall: '已安裝完成。',
  doneUpdate: '已更新完成。',
  doneLogin: '請在剛開啟的終端機視窗登入。',
  doneManualLogin: '登入終端機沒有開起來，請自己開終端機登入 Claude。',
  failInstall: '這次沒有安裝成功，可以再按一次「進行安裝」；原因已記在記錄裡。',
  failUpdate: '這次沒有更新成功，可以再按一次「進行更新」；原因已記在記錄裡。',
})

const npmText = (upd, tool) => upd
  ? { confirm: t('tool_install.npm_confirm_update', { tool }), running: t('tool_install.npm_running_update', { tool }) }
  : { confirm: t('tool_install.npm_confirm_install', { tool }), running: t('tool_install.npm_running_install', { tool }) }
const offered = (toolId, installKind) => toolId === 'claude' || installKind === 'npm'

/**
 * 這一列該不該有鈕：旗標開、只有 Claude、這台能由 ASN 安裝（install_available，目前只有 Windows）才可能有。
 * 沒裝 → install；裝了且狀態是「有新版」→ update；已是最新版、暫時查不到、裝了但查不到最新 → 不放。
 * → 'install' | 'update' | null
 */
export function installBtnKind({ enabled = LAUNCH_INSTALL_BTN, toolId, installKind, installAvail, installed, status } = {}) {
  if (enabled !== true || !offered(toolId, installKind) || installAvail !== true) return null
  if (installed === false) return 'install'
  if (installed === true && status?.version_state === 'behind' && status.latest) return 'update'
  return null
}

export function installRowView({ enabled = LAUNCH_INSTALL_BTN, toolId, installKind, label = '', installAvail, installed, status, ui = {} } = {}) {
  if (enabled !== true || !offered(toolId, installKind) || installAvail !== true) return null
  const mine = ui.toolId === toolId
  const stage = mine ? ui.stage ?? 'idle' : 'idle'
  const live = installBtnKind({ enabled, toolId, installKind, installAvail, installed, status })
  const kind = stage === 'idle' ? live : (ui.kind ?? null)
  if (!kind) return null
  const upd = kind === 'update'
  const npm = installKind === 'npm' ? npmText(upd, label) : null
  return {
    toolId,
    kind,
    label: (live ?? kind) === 'update' ? TOOL_INSTALL_TEXT.update : TOOL_INSTALL_TEXT.install,
    showButton: (stage === 'idle' || stage === 'done') && live !== null,
    liveKind: live,
    confirm: stage === 'confirm' ? { text: npm ? npm.confirm : upd ? TOOL_INSTALL_TEXT.confirmUpdate : TOOL_INSTALL_TEXT.confirmInstall, yes: upd ? TOOL_INSTALL_TEXT.yesUpdate : TOOL_INSTALL_TEXT.yesInstall, no: TOOL_INSTALL_TEXT.no } : null,
    running: stage === 'running' ? (npm ? npm.running : upd ? TOOL_INSTALL_TEXT.runningUpdate : TOOL_INSTALL_TEXT.runningInstall) : '',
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
    const upd = s.kind === 'update'
    s.stage = 'running'
    try {
      const r = await install(toolId)
      s.ok = r?.ok === true
      if (!s.ok) log(`${toolId} 安裝／更新沒有成功`, r?.message ?? '')
      if (r?.plain === true) s.text = r.message
      else if (s.ok) s.text = (upd ? TOOL_INSTALL_TEXT.doneUpdate : TOOL_INSTALL_TEXT.doneInstall) + (r.opened_login === true ? TOOL_INSTALL_TEXT.doneLogin : r.login_manual === true ? TOOL_INSTALL_TEXT.doneManualLogin : '')
      else s.text = upd ? TOOL_INSTALL_TEXT.failUpdate : TOOL_INSTALL_TEXT.failInstall
    } catch (e) {
      s.ok = false; s.text = upd ? TOOL_INSTALL_TEXT.failUpdate : TOOL_INSTALL_TEXT.failInstall
      log(`${toolId} 安裝／更新呼叫失敗`, errText(e))
    }
    s.stage = 'done'
    try { await refresh() } catch (e) { log('安裝後重查狀態失敗', errText(e)) }
  }
  const clear = () => { if (s.stage === 'done') { s.stage = 'idle'; s.toolId = ''; s.kind = null; s.ok = null; s.text = '' } }
  return { state: s, ask, decline, confirm, clear }
}
