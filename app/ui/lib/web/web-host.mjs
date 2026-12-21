import { getLocal, setLocal } from '../settings/local-prefs.mjs'
import { WEB_SUPPORTED_COMMANDS } from './web-commands.mjs'

export const WEB_UNSUPPORTED_CODE = 'web:unsupported'
export const WEB_UNSUPPORTED_TEXT = '網頁版還沒有這個功能'
export const WEB_STORE_KEY = 'asnWebStore'

export const webUnsupported = () => new Error(`[${WEB_UNSUPPORTED_CODE}] ${WEB_UNSUPPORTED_TEXT}`)
export const webUnsupportedError = () => Object.assign(new Error(WEB_UNSUPPORTED_TEXT), { code: WEB_UNSUPPORTED_CODE })

const checkedLink = url => {
  let parsed
  try { parsed = new URL(String(url)) } catch { throw new Error('這個網址不能開') }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('這個網址不能開')
  return parsed.href
}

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
  for (const [k, v] of Object.entries(patch ?? {})) { if (v === null) delete cur[k]; else cur[k] = v }
  return JSON.stringify(cur)
}

export function createWebHost({ storage = undefined, openTab = url => globalThis.open?.(url, '_blank', 'noopener,noreferrer') } = {}) {
  const listeners = new Map()
  const on = (evt, fn) => {
    if (!listeners.has(evt)) listeners.set(evt, new Set())
    listeners.get(evt).add(fn)
    return Promise.resolve(() => listeners.get(evt)?.delete(fn))
  }
  const emit = async (evt, payload) => { for (const fn of [...(listeners.get(evt) ?? [])]) fn(payload) }
  const handlers = {
    open_link: ({ url }) => { openTab(checkedLink(url)) },
    store_load: ({ name }) => { const all = readStore(storage); return Object.prototype.hasOwnProperty.call(all, name) ? all[name] : null },
    store_save: ({ name, text }) => { writeStore(storage, { ...readStore(storage), [name]: String(text) }) },
    settings_patch: ({ name, patch }) => { const all = readStore(storage); writeStore(storage, { ...all, [name]: mergePatch(all[name], patch) }) },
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
