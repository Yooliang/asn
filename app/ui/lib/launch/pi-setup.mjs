// 設定頁「進階設定 → pi」（#2923，原在啟動設定）的「pi 與 ASN 互通」區塊（#240 方案 A）的純邏輯與文案（node 與瀏覽器都能跑，不碰 DOM、不碰 Tauri）。
// 經使用者同意，ASN 用 pi 官方的 `pi install` 替他的 pi 加裝 ASN 擴充，之後他自己開的 pi 會自動連上 ASN；可隨時移除，設定還原。
// 給人看的文字：純繁體中文，不出現「收發室」（對使用者說「我們這套軟體」「ASN」）。

import { t } from '../i18n/t.mjs'
import { CONNECT_TEXT, PI_DOC_URL } from './connect-tools.mjs'
export const PI_SETUP_TEXT = {
  get title() { return t('pi_setup.title') },
  get off() { return t('pi_setup.off') },
  get offAuto() { return t('pi_setup.off_auto') },
  get on() { return t('pi_setup.on') },
  get stale() { return t('pi_setup.stale') },
  get consent() { return t('pi_setup.consent') },
  get noExt() { return t('pi_setup.no_ext') },
  get ask() { return t('pi_setup.ask') },
  get agree() { return t('pi_setup.agree') },
  get cancel() { return t('common.cancel') },
  get remove() { return t('pi_setup.remove') },
  get reinstall() { return t('pi_setup.reinstall') },
  get busy() { return t('pi_setup.busy') },
  get installed() { return t('pi_setup.installed') },
  get removed() { return t('pi_setup.removed') },
  failed: reason => t('pi_setup.failed', { reason }),
}

/** 後端回來的狀態 → 乾淨的物件（壞值當保守預設） */
export function normalizePiSetup(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  return { pi: r.pi === true, ext: r.ext === true, installed: r.installed === true, stale: Number.isInteger(r.stale) && r.stale > 0 ? r.stale : 0, auto: r.auto !== false }
}

/**
 * 畫面要的樣子。raw＝後端狀態（還沒查到＝null）；ui＝{ busy, confirm, msg }。
 * 這台電腦找不到 pi、而且也沒裝過擴充＝不顯示這一區（回 null），沒裝 pi 的人不會被打擾。
 */
export function piSetupView(raw, ui = {}) {
  if (!raw) return null
  const s = normalizePiSetup(raw)
  // 沒偵測到 pi（#343）：卡片照樣出現，說明裝好後可以回來開啟互通，附官方說明（網址寫死在程式裡）
  if (!s.pi && !s.installed) return { title: PI_SETUP_TEXT.title, missing: true, lines: [CONNECT_TEXT.piMissing], docUrl: PI_DOC_URL, docLabel: CONNECT_TEXT.piDoc, consent: '', msg: '', busy: false, showAsk: false, showAgree: false, showCancel: false, showRemove: false, showReinstall: false, showLogin: false }
  const busy = ui.busy === true
  const confirm = ui.confirm === true && !s.installed && !busy
  const lines = [s.installed ? PI_SETUP_TEXT.on : s.auto ? PI_SETUP_TEXT.off : PI_SETUP_TEXT.offAuto]
  if (s.stale > 0) lines.push(PI_SETUP_TEXT.stale)
  if (!s.ext && !s.installed) lines.push(PI_SETUP_TEXT.noExt)
  if (busy) lines.push(PI_SETUP_TEXT.busy)
  return {
    title: PI_SETUP_TEXT.title,
    installed: s.installed,
    lines,
    consent: confirm ? PI_SETUP_TEXT.consent : '',
    msg: typeof ui.msg === 'string' ? ui.msg : '',
    busy,
    // 哪些按鈕要出現（畫面各自對應固定的指令，不用動態 op，守門測試才對得上）
    showAsk: !s.installed && !confirm && s.ext,
    showAgree: confirm && s.ext,
    showCancel: confirm,
    showRemove: s.installed,
    showReinstall: s.installed && s.stale > 0 && s.ext,
    showLogin: s.pi,   // 「登入 pi」：幫使用者開一個終端機跑 pi，讓他自己打 /login（#343）
    loginLabel: CONNECT_TEXT.piLogin,
    askLabel: PI_SETUP_TEXT.ask,
    agreeLabel: PI_SETUP_TEXT.agree,
    cancelLabel: PI_SETUP_TEXT.cancel,
    removeLabel: PI_SETUP_TEXT.remove,
    reinstallLabel: PI_SETUP_TEXT.reinstall,
  }
}

/** 後端錯誤 → 給人看的一句話 */
export const piSetupError = e => PI_SETUP_TEXT.failed(String(e?.message ?? e ?? '').slice(0, 500))
