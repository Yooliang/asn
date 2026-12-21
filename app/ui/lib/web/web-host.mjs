import { getLocal, setLocal } from '../settings/local-prefs.mjs'
import { WEB_SUPPORTED_COMMANDS } from './web-commands.mjs'

export const WEB_UNSUPPORTED_CODE = 'web:unsupported'
export const WEB_UNSUPPORTED_TEXT = '網頁版還沒有這個功能'
export const WEB_STORE_KEY = 'asnWebStore'

export const webUnsupported = () => new Error(`[${WEB_UNSUPPORTED_CODE}] ${WEB_UNSUPPORTED_TEXT}`)
export const webUnsupportedError = () => Object.assign(new Error(WEB_UNSUPPORTED_TEXT), { code: WEB_UNSUPPORTED_CODE })

export const LINK_MAX_LENGTH = 2000
const LINK_REFUSED = '這個網址不能開'
const POPUP_BLOCKED = '瀏覽器擋下了新分頁，請允許這個網站開啟新視窗後再試一次'

export const linkAllowed = url => {
  if (typeof url !== 'string' || !url || url.length > LINK_MAX_LENGTH || /[\s\u0000-\u001f\u007f-\u009f]/u.test(url)) return false
  if (!URL.canParse(url)) return false
  const parsed = new URL(url)
  return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname !== '' && parsed.username === '' && parsed.password === ''
}

const openInNewTab = url => {
  const tab = globalThis.open?.(url, '_blank')
  if (tab) tab.opener = null
  return tab
}

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const setOwn = (o, k, v) => { Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true }) }

const plain = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})
const parseObject = (text, what) => {
  try { return plain(text ? JSON.parse(text) : {}) } catch (e) { console.warn('[ASN]', `網頁存檔${what}格式錯誤，當作空的：${String(e?.message ?? e)}`); return {} }
}
const readStore = storage => parseObject(getLocal(WEB_STORE_KEY, storage), '')
const writeStore = (storage, all) => {
  if (!setLocal(WEB_STORE_KEY, JSON.stringify(all), storage)) throw new Error('瀏覽器存不進設定，請檢查是否關閉了網站資料儲存')
}

function mergePatch(text, patch) {
  const cur = parseObject(text, '內的設定')
  for (const [k, v] of Object.entries(patch ?? {})) { if (v === null) delete cur[k]; else setOwn(cur, k, v) }
  return JSON.stringify(cur)
}

export function createWebHost({ storage = undefined, openTab = openInNewTab } = {}) {
  const listeners = new Map()
  const on = (evt, fn) => {
    if (!listeners.has(evt)) listeners.set(evt, new Set())
    listeners.get(evt).add(fn)
    return Promise.resolve(() => listeners.get(evt)?.delete(fn))
  }
  const emit = async (evt, payload) => { for (const fn of [...(listeners.get(evt) ?? [])]) fn(payload) }
  const handlers = {
    open_link: ({ url }) => {
      if (!linkAllowed(url)) throw new Error(LINK_REFUSED)
      if (!openTab(url)) throw new Error(POPUP_BLOCKED)
    },
    store_load: ({ name }) => { const all = readStore(storage); return hasOwn(all, name) ? all[name] : null },
    store_save: ({ name, text }) => { writeStore(storage, { ...readStore(storage), [name]: String(text) }) },
    settings_patch: ({ name, patch }) => { const all = readStore(storage); writeStore(storage, { ...all, [name]: mergePatch(hasOwn(all, name) ? all[name] : undefined, patch) }) },
  }
  return {
    kind: 'web',
    available: true,
    hasEvent: true,
    invoke: async (cmd, args) => {
      if (!WEB_SUPPORTED_COMMANDS.includes(cmd)) throw webUnsupported()
      return handlers[cmd](args ?? {})
    },
    listen: on,
    listenOwn: on,
    emit,
    emitTo: (_target, evt, payload) => emit(evt, payload),
    window: null,
  }
}
