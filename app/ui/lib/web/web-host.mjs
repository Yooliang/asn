import { parseUrl } from '../core/parse-url.mjs'
import { getLocal, setLocal } from '../settings/local-prefs.mjs'
import { WEB_BACKEND_COMMANDS, WEB_LOCAL_COMMANDS, WEB_SUPPORTED_COMMANDS } from './web-commands.mjs'
import { webUnsupported, webUnsupportedError } from './web-errors.mjs'
import { isNewer } from '../update/update.mjs'
import { groupRequest, pairRequest } from './web-requests.mjs'
import { bytesBase64, downloadAttachment, fetchAttachment, sendAttachment, triggerDownload } from './web-attach.mjs'
import { sendBody } from './web-requests.mjs'
import { speakBytes } from './web-speak.mjs'
import { WEB_MAIL_AGENT, WEB_WINDOW_NAME } from './web-presence.mjs'
import { normalizeCfg } from '../voice/voice-prefs.mjs'
import { keepOtherTabs } from './web-unsent.mjs'
import { WEB_STORE_KEY } from './web-save-limit.mjs'

export const WEB_VOICE_STORE = 'voice'
const WEB_CHATS_STORE = 'chats'
const VOICE_BAD = '念出設定的格式不對，沒有存'


export const LINK_MAX_LENGTH = 2000
export const LINK_REFUSED = '這個網址不能開'
export const POPUP_BLOCKED = '瀏覽器擋下了新分頁，請允許這個網站開啟新視窗後再試一次'

export const linkAllowed = url => {
  if (typeof url !== 'string' || !url || url.length > LINK_MAX_LENGTH || /[\s\u0000-\u001f\u007f-\u009f]/u.test(url)) return false
  const parsed = parseUrl(url)
  if (!parsed) return false
  return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname !== '' && parsed.username === '' && parsed.password === ''
}

export const openInNewTab = url => {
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

export const WEB_SIGNED_OUT_EVENT = 'asn:web-signed-out'

export const webStartupInfo = ({ signedIn, version }) => ({
  node: '',
  window_name: WEB_WINDOW_NAME,
  window_name_custom: false,
  old_names: [WEB_MAIL_AGENT],
  error: null,
  needs_login: !signedIn,
  has_node: false,
  last_login: null,
  shot: false,
  poll_ms: 120_000,
  roster_ms: 60_000,
  version,
})

export function createWebHost({ storage = undefined, openTab = openInNewTab, backend = null, base = '', fetchFn = undefined, releases = null, auth = null, version = '', latest = async () => version, reload = () => {}, download = triggerDownload, tabs = null, invites = null, view = null } = {}) {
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
    store_save: ({ name: file, text }) => { const all = readStore(storage); writeStore(storage, { ...all, [file]: file === WEB_CHATS_STORE && hasOwn(all, file) ? keepOtherTabs(all[file], String(text)) : String(text) }) },
    startup_info: async () => { if (auth) await auth.boot(); return webStartupInfo({ signedIn: auth ? auth.status().signed_in : false, version }) },
    auth_status: async () => { if (auth) await auth.boot(); const st = auth ? auth.status() : { signed_in: false, reason: '', failure: '' }; return { signed_in: st.signed_in, email: st.email || null, login_not_saved: false, notice: st.reason, failure: st.failure, ...(st.pin ? { pin: st.pin } : {}) } },
    auth_login: ({ provider }) => { if (!auth) throw webUnsupported(); return auth.login(provider) },
    web_pin_save: ({ pin }) => { if (!auth) throw webUnsupported(); return auth.setPin(pin) },
    web_pin_open: ({ pin }) => { if (!auth) throw webUnsupported(); return auth.openPin(pin) },
    web_pin_forgot: () => { if (!auth) throw webUnsupported(); return auth.forgotPin() },
    auth_logout: () => { if (!auth) throw webUnsupported(); return auth.logout() },
    voice_cfg_get: () => { const all = readStore(storage); return normalizeCfg(hasOwn(all, WEB_VOICE_STORE) ? all[WEB_VOICE_STORE] : null) },
    voice_cfg_set: ({ cfg }) => {
      if (!cfg || typeof cfg !== 'object' || typeof cfg.tts_voice !== 'string' || typeof cfg.tts_auto !== 'boolean') throw new Error(VOICE_BAD)
      writeStore(storage, { ...readStore(storage), [WEB_VOICE_STORE]: normalizeCfg(cfg) })
    },
    update_feed: () => null,
    invite_pending: () => (invites ? invites.take() : null),
    update_check: async () => { const now = await latest(); return isNewer(now, version) ? { version: now, notes: '' } : null },
    update_install: () => reload(),
    term_view_remote_available: () => (view ? view.available() : false),
    term_view_remote_start: ({ toNode, partner, machine, scope }) => { if (!view) throw webUnsupported(); return view.start(toNode, partner, machine, scope ?? 'view') },
    term_view_remote_input: ({ id, data, paste }) => { if (!view) throw webUnsupported(); return view.send(id, data, paste === true) },
    term_view_remote_set: ({ id, paused }) => { if (view) view.pause(id, paused === true) },
    term_view_remote_stop: ({ id }) => { if (view) view.stop(id) },
    settings_patch: ({ name, patch }) => { const all = readStore(storage); writeStore(storage, { ...all, [name]: mergePatch(hasOwn(all, name) ? all[name] : undefined, patch) }) },
  }
  const toBackend = async (cmd, args) => {
    if (backend === null) throw webUnsupported()
    const spec = WEB_BACKEND_COMMANDS[cmd]
    if (cmd === 'relay_inbox' && tabs) return tabs.inbox(() => backend.call(spec.action))
    if (cmd === 'relay_ack' && tabs) return tabs.ack(args.ids, ids => backend.call(spec.action, { body: spec.body({ ids }) }))
    if (spec) {
      const body = spec.body ? spec.body(args) : undefined
      let out
      try { out = await backend.call(spec.action, { query: spec.query?.(args), body }) } catch (e) {
        const mapped = spec.onError?.(e)
        if (mapped) return mapped
        throw e
      }
      return spec.reshape ? spec.reshape(out) : out
    }
    const deps = { backend, base, fetchFn }
    if (cmd === 'site_releases') { if (!releases) throw webUnsupported(); return releases({ force: args.force === true }) }
    if (cmd === 'relay_group') { const { action, body } = groupRequest(args); return backend.call(action, { body }) }
    if (cmd === 'relay_pair') { const { action, body } = pairRequest(args); return backend.call(action, { body }) }
    if (cmd === 'relay_send_attachment') return sendAttachment(deps, args.payload, { sendBody })
    if (cmd === 'relay_attachment_fetch') return fetchAttachment(deps, args.id)
    if (cmd === 'relay_attachment_save') return downloadAttachment(deps, args.id, { download })
    const { mime, data } = await speakBytes(backend, { voice: handlers.voice_cfg_get().tts_voice, ...args })
    return { mime: mime.startsWith('audio/') ? mime : 'audio/mpeg', audio: bytesBase64(data) }
  }
  if (auth) auth.onChange(() => { if (!auth.status().signed_in) void emit(WEB_SIGNED_OUT_EVENT, {}) })
  return {
    kind: 'web',
    available: true,
    hasEvent: true,
    invoke: async (cmd, args) => {
      if (!WEB_SUPPORTED_COMMANDS.includes(cmd)) throw webUnsupported()
      if (!WEB_LOCAL_COMMANDS.includes(cmd)) return toBackend(cmd, args ?? {})
      return handlers[cmd](args ?? {})
    },
    listen: on,
    listenOwn: on,
    emit,
    emitTo: (_target, evt, payload) => emit(evt, payload),
    window: null,
  }
}
