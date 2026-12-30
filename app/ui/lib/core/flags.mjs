export const AGENT_INSTALL_UI = false

export const LAUNCH_INSTALL_BTN = false
export const LAUNCH_INSTALL_CODEX_BTN = false
export const LAUNCH_INSTALL_GEMINI_BTN = false

export const PI_VIA_READY = true

const INSTALL_BTN = Object.freeze({ claude: LAUNCH_INSTALL_BTN, codex: LAUNCH_INSTALL_CODEX_BTN, agy: LAUNCH_INSTALL_GEMINI_BTN })
export const launchInstallOn = toolId => Object.hasOwn(INSTALL_BTN, toolId) && (INSTALL_BTN[toolId] === true || globalThis.__smokeLaunchInstallBtn?.includes?.(toolId) === true)

export const agentInstallUiOn = () => AGENT_INSTALL_UI === true || globalThis.__smokeAgentInstallUi === true

export const FLAGS = Object.freeze([
  Object.freeze({
    name: 'AGENT_INSTALL_UI',
    value: AGENT_INSTALL_UI,
    purpose: '「安裝並登入」入口總開關',
    readers: Object.freeze(['ui/lib/device/new-computer-guide.mjs', 'ui/lib/settings/settings-panel.mjs', 'ui/pages/list/use-devices-voice.mjs']),
    via: Object.freeze(['agentInstallUiOn']),
  }),
  Object.freeze({
    name: 'LAUNCH_INSTALL_BTN',
    value: LAUNCH_INSTALL_BTN,
    purpose: '進階設定 Claude 頁的「進行安裝／進行更新」按鈕',
    readers: Object.freeze(['ui/lib/launch/tool-install.mjs', 'ui/pages/list/list.js']),
    via: Object.freeze(['launchInstallOn']),
  }),
  Object.freeze({
    name: 'LAUNCH_INSTALL_CODEX_BTN',
    value: LAUNCH_INSTALL_CODEX_BTN,
    purpose: '進階設定 Codex 頁的「進行安裝／進行更新」按鈕',
    readers: Object.freeze(['ui/lib/launch/tool-install.mjs', 'ui/pages/list/list.js']),
    via: Object.freeze(['launchInstallOn']),
  }),
  Object.freeze({
    name: 'LAUNCH_INSTALL_GEMINI_BTN',
    value: LAUNCH_INSTALL_GEMINI_BTN,
    purpose: '進階設定 Gemini 頁的「進行安裝／進行更新」按鈕',
    readers: Object.freeze(['ui/lib/launch/tool-install.mjs', 'ui/pages/list/list.js']),
    via: Object.freeze(['launchInstallOn']),
  }),
  Object.freeze({
    name: 'PI_VIA_READY',
    value: PI_VIA_READY,
    purpose: '開新夥伴對話框的「經 pi」選項是否就緒',
    readers: Object.freeze(['ui/pages/list/list.js']),
  }),
])
