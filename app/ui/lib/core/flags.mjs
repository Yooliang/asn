import { t } from '../i18n/t.mjs'

export const AGENT_INSTALL_UI = false

export const LAUNCH_INSTALL_BTN = false

export const PI_VIA_READY = true

export const CODEX_MANAGE_UI = false

export const codexManageOn = () => CODEX_MANAGE_UI === true || globalThis.__smokeCodexManage === true

export const launchInstallOn = () => LAUNCH_INSTALL_BTN === true || globalThis.__smokeLaunchInstallBtn === true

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
    purpose: '開視窗對話框 Claude 那一列的「進行安裝／更新」按鈕',
    readers: Object.freeze(['ui/lib/launch/tool-install.mjs', 'ui/pages/list/list.js']),
    via: Object.freeze(['launchInstallOn']),   // list.js 不直接用旗標名，經 launchInstallOn 讀（含冒煙掛勾）
  }),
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
    readers: Object.freeze(['ui/lib/partner/partner-ops.mjs', 'ui/lib/partner/takeover.mjs', 'ui/lib/settings/compact-handoff.mjs', 'ui/lib/tasks/subagents.mjs', 'ui/lib/account/switch-vendors.mjs']),
    via: Object.freeze(['codexManageOn']),
  }),
])
