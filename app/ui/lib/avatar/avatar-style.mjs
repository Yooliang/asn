// 這台設備用哪一種自動頭像風格（#2826）。只存本機，每台設備各自選。
//   在 computed／畫面樣板裡呼叫的話，換風格或分檔載到時會自己重畫。
//   別的視窗改了：本視窗聽瀏覽器的 storage 事件，另外由改的那個視窗送 asn:avatar-style 事件（同外觀的做法）。
import * as vendor from '../../vendor/dicebear.mjs'
import { getLocal, setLocal } from '../settings/local-prefs.mjs'
import { DEFAULT_AVATAR_STYLE, avatarStyleOf } from './avatar-styles.mjs'

export const AVATAR_STYLE_KEY = 'asnAvatarStyle'

const defs = new Map([[DEFAULT_AVATAR_STYLE, vendor.botttsNeutral], ['shapes', vendor.shapes]])
const loading = new Map()
const broken = new Map()
let chosen = null
let version = null
const track = () => { version ??= globalThis.Vue?.shallowRef(0) ?? null; return version?.value }
const bump = () => { if (version) version.value++ }

export function currentAvatarStyle() {
  track()
  chosen ??= avatarStyleOf(getLocal(AVATAR_STYLE_KEY)).id
  return chosen
}

const importStyle = (s, tries) => (tries ? import(new URL(`../../vendor/dicebear-${s}.mjs?r=${tries}`, import.meta.url)) : import(`../../vendor/dicebear-${s}.mjs`))

export function loadAvatarStyle(id, load = importStyle) {
  const s = avatarStyleOf(id).id
  if (defs.has(s)) return Promise.resolve(defs.get(s))
  let p = loading.get(s)
  if (!p) {
    p = load(s, broken.get(s) ?? 0).then(
      m => { defs.set(s, m); broken.delete(s); bump(); return m },
      e => { console.info(`[ASN] 頭像風格 ${s} 載不到，先用預設`, String(e?.message ?? e)); broken.set(s, (broken.get(s) ?? 0) + 1); loading.delete(s); bump(); return null })
    loading.set(s, p)
  }
  return p
}

export function avatarStyleBroken(id) {
  track()
  return broken.has(avatarStyleOf(id).id)
}

export function drawableStyle(id) {
  track()
  const s = avatarStyleOf(id).id
  if (defs.has(s)) return [s, defs.get(s)]
  if (!broken.has(s)) void loadAvatarStyle(s)
  return [DEFAULT_AVATAR_STYLE, defs.get(DEFAULT_AVATAR_STYLE)]
}

// 別的視窗改過來的值
export function syncAvatarStyle(id) {
  const s = avatarStyleOf(id).id
  if (s !== chosen) { chosen = s; bump() }
  void loadAvatarStyle(s)
}

// 使用者選了一種：記在這台、這個視窗馬上換；電腦版另外給 broadcast（Tauri 的 emit）讓其他視窗跟著換
export function setAvatarStyle(id, broadcast) {
  const s = avatarStyleOf(id).id
  setLocal(AVATAR_STYLE_KEY, s)
  syncAvatarStyle(s)
  if (typeof broadcast === 'function') void broadcast('asn:avatar-style', s)
}

globalThis.window?.addEventListener?.('storage', e => { if (e?.key === AVATAR_STYLE_KEY) syncAvatarStyle(e.newValue) })
