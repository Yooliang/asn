import { t } from '../i18n/t.mjs'

export const AGENT_INSTALL_UI = false

export const LAUNCH_INSTALL_BTN = false
export const LAUNCH_INSTALL_CODEX_BTN = false
export const LAUNCH_INSTALL_GEMINI_BTN = false
export const LAUNCH_INSTALL_PI_BTN = false
export const LAUNCH_INSTALL_MINIMAX_BTN = false
export const LAUNCH_INSTALL_GROK_BTN = false

export const PI_VIA_READY = true

export const CODEX_MANAGE_UI = false

export const MINIMAX_ACCOUNTS_UI = false
export const minimaxAccountsOn = () => MINIMAX_ACCOUNTS_UI === true || globalThis.__smokeMinimaxAccounts === true

export const codexManageOn = () => CODEX_MANAGE_UI === true || globalThis.__smokeCodexManage === true

const INSTALL_BTN = Object.freeze({ claude: LAUNCH_INSTALL_BTN, codex: LAUNCH_INSTALL_CODEX_BTN, agy: LAUNCH_INSTALL_GEMINI_BTN, pi: LAUNCH_INSTALL_PI_BTN, mcode: LAUNCH_INSTALL_MINIMAX_BTN, grok: LAUNCH_INSTALL_GROK_BTN })
export const launchInstallOn = toolId => Object.hasOwn(INSTALL_BTN, toolId) && (INSTALL_BTN[toolId] === true || globalThis.__smokeLaunchInstallBtn?.includes?.(toolId) === true)

export const agentInstallUiOn = () => AGENT_INSTALL_UI === true || globalThis.__smokeAgentInstallUi === true

const installFlag = (name, value, page) => Object.freeze({
  name,
  value,
  purpose: `進階設定 ${page} 頁的「進行安裝／進行更新」按鈕`,
  readers: Object.freeze(['ui/lib/launch/tool-install.mjs', 'ui/pages/list/list.js']),
  via: Object.freeze(['launchInstallOn']),
})

export const FLAGS = Object.freeze([
  Object.freeze({
    name: 'AGENT_INSTALL_UI',
    value: AGENT_INSTALL_UI,
    purpose: '「安裝並登入」入口總開關',
    readers: Object.freeze(['ui/lib/device/new-computer-guide.mjs', 'ui/lib/settings/settings-panel.mjs', 'ui/pages/list/use-devices-voice.mjs']),
    via: Object.freeze(['agentInstallUiOn']),
  }),
  installFlag('LAUNCH_INSTALL_BTN', LAUNCH_INSTALL_BTN, 'Claude'),
  installFlag('LAUNCH_INSTALL_CODEX_BTN', LAUNCH_INSTALL_CODEX_BTN, 'Codex'),
  installFlag('LAUNCH_INSTALL_GEMINI_BTN', LAUNCH_INSTALL_GEMINI_BTN, 'Gemini'),
  installFlag('LAUNCH_INSTALL_PI_BTN', LAUNCH_INSTALL_PI_BTN, 'pi'),
  installFlag('LAUNCH_INSTALL_MINIMAX_BTN', LAUNCH_INSTALL_MINIMAX_BTN, 'MiniMax'),
  installFlag('LAUNCH_INSTALL_GROK_BTN', LAUNCH_INSTALL_GROK_BTN, 'Grok'),
  Object.freeze({
    name: 'PI_VIA_READY',
    value: PI_VIA_READY,
    purpose: '開新夥伴對話框的「經 pi」選項是否就緒',
    readers: Object.freeze(['ui/pages/list/list.js']),
  }),
  Object.freeze({
    name: 'CODEX_MANAGE_UI',
    value: CODEX_MANAGE_UI,
    purpose: t('flags.codex_manage'),
    readers: Object.freeze(['ui/lib/partner/partner-ops.mjs']),
    via: Object.freeze(['codexManageOn']),
  }),
  Object.freeze({
    name: 'MINIMAX_ACCOUNTS_UI',
    value: MINIMAX_ACCOUNTS_UI,
    purpose: t('flags.minimax_accounts'),
    readers: Object.freeze(['ui/lib/account/switch-vendors.mjs']),
    via: Object.freeze(['minimaxAccountsOn']),
  }),
])
