// 平台能力表：網頁版（尚無網頁版，目前沒有人使用）。先寫成保守值：一律沒有，之後真的做網頁殼時再逐項打開。
// 鍵與順序和 caps-desktop.mjs 完全一致；每個能力的意思看 caps-desktop.mjs 的註解。
// 能力名稱 11-26 依審查定案，之後不改（#1763 F1；#1853 第 3 張會直接引用）。
export const capsWeb = Object.freeze({
  tray: false,
  desktopWindow: false,
  autostart: false,
  guard: false,
  bridge: false,
  localSpeech: false,
  readAloud: true,
  hostAgents: false,
  claudeLocalLogs: false,
  push: false,
  shellSelfUpdate: false,  // 網頁版由伺服器更新，重新整理就是新版，沒有外殼自己更新這回事
  vibrate: false,
  desktopToast: false,
  quotaReader: false,
  taskManager: false,
  biometric: false,
  qrShow: false,
  shellVoice: false,
  storeUpdate: false,
  touchKeyboard: false,
  perfTrace: false,
  notifySound: true,
  browserNotify: true,
  knownPeers: false,
  accountRoster: false,
  cloudAdd: false,
})
