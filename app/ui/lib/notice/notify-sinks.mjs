import { bannerHost, AsnBannerHost } from './banner-host.mjs'
import { createNoticeDStore } from './notice-d-store.mjs'
import { notify, registerSink, messageText } from './notify.mjs'
import { barRecordEntry, clipRecord } from '../status/bar-status.mjs'

export const LEVEL_TONE = Object.freeze({ danger: 'danger', warn: 'warn', info: 'info', plain: 'plain' })

export const clipRecordLine = text => clipRecord(text)

export const recordRow = (text, extra = {}) => barRecordEntry({ ...extra, text })

export const tableRecordRow = (key, slots, extra) => recordRow(messageText(key, slots), extra)

export function recordSink(write) {
  return {
    visible: () => true,
    show: (msg, ctx) => write(recordRow(msg.text, ctx?.entry)),
  }
}

export function toastSink(windowApi, { isOn = () => true, log = (...a) => console.info(...a) } = {}) {
  const failed = e => log('[ASN] 右下角提示開不起來', String(e?.message ?? e))
  return {
    visible: () => isOn(),
    show: (msg, ctx) => { try { void Promise.resolve(windowApi.showToast({ ...ctx?.toast, title: msg.title, line: msg.text })).catch(failed) } catch (e) { failed(e) } },
  }
}

export function barSink(bar, { isOpen = () => true } = {}) {
  return {
    visible: (msg, ctx) => isOpen(msg.friendId || ctx?.friendId || ''),
    show: msg => bar.show({ key: msg.group, text: msg.text, seconds: msg.seconds, priority: msg.priority, friendId: msg.friendId, tone: msg.tone || LEVEL_TONE[msg.level] || 'plain', record: msg.record, rid: msg.rid, tail: msg.tail || undefined, look: msg.look }),
    withdraw: group => bar.withdraw(group),
  }
}

export function bannerSink(host) {
  return {
    visible: () => true,
    show: msg => host.show({ key: msg.group ?? msg.key, text: msg.text, level: msg.level, priority: msg.priority, seconds: msg.seconds, action: msg.action, actionBusy: msg.actionBusy, busy: msg.busy, onAction: msg.onAction, onClose: msg.onClose, closable: msg.entry !== true }),
    withdraw: key => host.withdraw(key),
  }
}

export function installBanner(app) {
  app.component('AsnBannerHost', AsnBannerHost)
  globalThis.addEventListener?.('asn-webview-reloaded', () => notify('webview_reloaded'))
  return registerSink('A', bannerSink(bannerHost))
}

export function installNoticeD(opts = {}) {
  const store = createNoticeDStore(opts)
  registerSink('D', store.sink)
  return store
}
