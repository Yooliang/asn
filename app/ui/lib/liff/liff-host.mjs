import { WEB_BACKEND_COMMANDS } from '../web/web-commands.mjs'
import { SIGNED_OUT_CODE } from '../web/web-backend.mjs'
import { webUnsupported } from '../web/web-errors.mjs'
import { groupRequest } from '../web/web-requests.mjs'
import { LINK_REFUSED, POPUP_BLOCKED, linkAllowed, openInNewTab } from '../web/web-host.mjs'
import { attachmentInfo, downloadAttachment, fetchAttachment, sendAttachment, triggerDownload } from '../web/web-attach.mjs'
import { CONNECT_FAILED, OFFLINE_TEXT } from '../notice/plain-errors.mjs'
import { SUSPENDED_CODE } from '../notice/suspended.mjs'
import { canRetry, LIFF_TEXT } from './liff-login.mjs'

export const LIFF_GROUP_ACTIONS = Object.freeze(['group_invite_preview', 'group_invite_accept', 'group_card_submit'])
export const LIFF_BACKEND_COMMANDS = Object.freeze(['relay_rooms', 'relay_room_read', 'relay_room_post'])
export const LIFF_ATTACH_COMMANDS = Object.freeze(['relay_send_attachment', 'relay_attachment_fetch', 'relay_attachment_save'])
export const LIFF_COMMANDS = Object.freeze([...LIFF_BACKEND_COMMANDS, 'relay_group', ...LIFF_ATTACH_COMMANDS, 'open_link'])
export const LIFF_UNUSABLE_EVENT = 'asn:liff-unusable'
export const LIFF_UNUSABLE_CODE = 'liff:unusable'

export const liffUnusableError = reason => Object.assign(new Error(LIFF_TEXT[reason] ?? LIFF_TEXT.unusable), { code: reason === 'redirecting' ? 'liff:redirecting' : LIFF_UNUSABLE_CODE, reason })

const blipError = reason => new Error(reason === 'offline' ? `${CONNECT_FAILED}：${OFFLINE_TEXT}` : LIFF_TEXT[reason])

const groupCall = args => {
  if (!LIFF_GROUP_ACTIONS.includes(args?.action)) throw webUnsupported()
  const { action, body } = groupRequest(args)
  return { action, options: { body } }
}

const backendCall = (cmd, args) => {
  if (cmd === 'relay_group') return groupCall(args)
  const spec = WEB_BACKEND_COMMANDS[cmd]
  return { action: spec.action, options: { query: spec.query?.(args), body: spec.body ? spec.body(args) : undefined } }
}

export function createLiffHost({ backend, login, base = '', fetchFn = undefined, download = triggerDownload, sdk = null, openTab = openInNewTab }) {
  const listeners = new Map()
  const on = (evt, fn) => {
    if (!listeners.has(evt)) listeners.set(evt, new Set())
    listeners.get(evt).add(fn)
    return Promise.resolve(() => listeners.get(evt)?.delete(fn))
  }
  const emit = async (evt, payload) => { for (const fn of [...(listeners.get(evt) ?? [])]) fn(payload) }
  const giveUp = reason => {
    void emit(LIFF_UNUSABLE_EVENT, { reason })
    return liffUnusableError(reason)
  }
  async function renewing(action, options) {
    for (let own = false; ;) {
      const used = login.turn?.()
      try { return await backend.call(action, options) } catch (e) {
        if (e?.code === SUSPENDED_CODE) throw giveUp('suspended')
        if (e?.code !== SIGNED_OUT_CODE) throw e
        if (own) throw giveUp('unusable')
      }
      const again = await login.renew(used)
      if (again.reason === 'redirecting') throw liffUnusableError('redirecting')
      if (again.reason !== 'full' && canRetry(again.reason)) throw blipError(again.reason)
      if (!again.ok) throw giveUp(again.reason)
      own = again.shared !== true
    }
  }
  const openOutside = url => {
    if (sdk?.isInClient?.()) return sdk.openWindow({ url, external: true })
    if (!openTab(url)) throw new Error(POPUP_BLOCKED)
  }
  const saveAttachment = async id => {
    if (!sdk?.isInClient?.()) return downloadAttachment(deps, id, { download })
    openOutside((await attachmentInfo(deps, id)).url)
    return ''
  }
  const deps = { backend: { call: renewing }, base, fetchFn }
  const attach = {
    relay_send_attachment: args => {
      if (typeof args.payload?.room !== 'string' || !args.payload.room) throw webUnsupported()
      return sendAttachment(deps, args.payload, { sendBody: () => { throw webUnsupported() } })
    },
    relay_attachment_fetch: args => fetchAttachment(deps, args.id),
    relay_attachment_save: args => saveAttachment(args.id),
  }
  async function call(cmd, args) {
    if (attach[cmd]) return attach[cmd](args)
    if (cmd === 'open_link') {
      if (!linkAllowed(args.url)) throw new Error(LINK_REFUSED)
      return openOutside(args.url)
    }
    const { action, options } = backendCall(cmd, args)
    return renewing(action, options)
  }
  return {
    kind: 'liff',
    available: true,
    hasEvent: true,
    invoke: async (cmd, args) => {
      if (!LIFF_COMMANDS.includes(cmd)) throw webUnsupported()
      return call(cmd, args ?? {})
    },
    listen: on,
    listenOwn: on,
    emit,
    emitTo: (_target, evt, payload) => emit(evt, payload),
    window: null,
  }
}
