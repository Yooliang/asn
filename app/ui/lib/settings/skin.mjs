import { t } from '../i18n/t.mjs'
import { getLocal, setLocal } from './local-prefs.mjs'
export const SKINS = ['aero', 'modern', 'line']
export const SKIN_LABEL = {
  get aero() { return t('skin.aero') },
  get modern() { return t('skin.modern') },
  get line() { return t('skin.bubble') },
}
export const SKIN_SHORT = SKIN_LABEL
export const DEFAULT_SKIN = 'aero'
export const SKIN_KEY = 'asnSkin'
export const normalizeSkin = v => (SKINS.includes(v) ? v : DEFAULT_SKIN)
export const AERO_LINK_ID = 'skin-aero-css'

export function setSkinAttr(doc, s) {
  if (!doc?.documentElement) return
  doc.documentElement.dataset.skin = s
  const link = doc.getElementById?.(AERO_LINK_ID)
  if (link) link.media = s === 'aero' ? 'all' : 'not all'
}


export function applySkin(v, { doc = globalThis.document, storage } = {}) {
  const s = normalizeSkin(v)
  setSkinAttr(doc, s)
  try { if (getLocal(SKIN_KEY, storage) !== s) setLocal(SKIN_KEY, s, storage) } catch {}
  return s
}

/** 視窗開啟時：讀記下來的那一套，並在別的視窗改了時跟著換；回傳目前這一套 */
export function initSkin({ doc = globalThis.document, storage, win = globalThis.window } = {}) {
  let cur = DEFAULT_SKIN
  try { cur = normalizeSkin(getLocal(SKIN_KEY, storage)) } catch {}
  setSkinAttr(doc, cur)
  win?.addEventListener?.('storage', e => { if (e?.key === SKIN_KEY) setSkinAttr(doc, normalizeSkin(e.newValue)) })
  return cur
}

/**
 * 依外觀算「實際生效」的頭像模式與文字底色（只在讀的時候用，絕不寫回存檔）：
 * LINE 外觀固定「頭像在泡泡旁（inline）、底色自動（auto）」，其他外觀照使用者自己的值。
 * 純函式：不改輸入；使用者切回復古 Aero／現代時，自己原本的設定完好如初。
 */
export const effectiveLook = (skin, look) => (skin === 'line' ? { ...look, dpMode: 'inline', bubble: 'auto' } : { ...look })
