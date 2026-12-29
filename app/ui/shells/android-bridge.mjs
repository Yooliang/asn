import { onShellEvent } from '../lib/mobile/shell-events.mjs'
import { parseExportResult, parseOpenResult, parseStillThere } from '../lib/mobile/mobile-saved.mjs'

const logThrown = (log, head, e) => {
  try { log(`${head}${e instanceof Error ? `${e.name}: ${e.message}` : `丟出的不是例外物件（${typeof e}）：${String(e)}`}`) } catch { log(`${head}丟出的東西轉不成文字（${typeof e}）`) }
}
const bridgeCaller = (b, log) => (fn, ...a) => {
  try { return typeof b[fn] === 'function' ? b[fn](...a) : undefined } catch (e) { logThrown(log, `外殼方法 ${fn} 出錯：`, e); return undefined }
}
const shellEvents = (win, name, log) => fn => onShellEvent(win, name, fn) ?? (log(`外殼事件 ${name} 沒有接上事件中心，收不到`), () => {})

export function androidBridge(win, { log = m => console.info('[ASN]', m) } = {}) {
  const b = win?.AsnAndroid
  if (!b || typeof b.vibrate !== 'function') return null
  const call = bridgeCaller(b, log)
  return {
    vibrate: ms => call('vibrate', ms),
    ...(typeof b.shareFile === 'function' && { shareFile: (name, mime, base64) => parseOpenResult(call('shareFile', name, mime, base64), log) }),
    exportFile: path => parseExportResult(call('exportFile', path), log),
    exportedStillThere: uris => parseStillThere(call('exportedStillThere', JSON.stringify(uris)), log),
    openDownloads: () => parseOpenResult(call('openDownloads'), log),
    relaunch: () => call('relaunch'),
    call: callBridge(win, b, log),
    read: readBridge(win, b, { log }),
    keepAwake: on => call('keepAwake', on === true),
    push: pushBridge(win, b, log),
    photo: photoBridge(win, b, log),
    ...(typeof b.takeOpenPage === 'function' && { openPage: fn => { const page = call('takeOpenPage'); if (page) fn(page); return shellEvents(win, 'shell:open', log)(e => fn(e.page)) } }),
    ...(typeof b.perfLog === 'function' && { perfLog: line => b.perfLog(String(line)) }),
  }
}

function pushBridge(win, b, log) {
  if (typeof b.pushState !== 'function') return null
  const run = bridgeCaller(b, log)
  return {
    state: () => { const s = run('pushState'); return s === 'ask' || s === 'granted' || s === 'denied' ? s : 'unavailable' },
    askPermission: () => run('pushAskPermission'),
    requestToken: () => run('pushRequestToken'),
    deleteToken: () => run('pushDeleteToken'),
    onEvent: shellEvents(win, 'shell:push', log),
  }
}

const PHOTO_STATES = new Set(['none', 'granted', 'ask', 'denied'])

function photoBridge(win, b, log) {
  if (typeof b.photoLocationState !== 'function') return null
  const run = bridgeCaller(b, log)
  const known = s => (PHOTO_STATES.has(s) ? s : 'unknown')
  return {
    state: () => known(run('photoLocationState')),
    keep: (on, ask = false) => known(run('photoKeepLocation', on === true, ask === true)),
    openSettings: () => run('photoLocationSettings') === true,
    onEvent: shellEvents(win, 'shell:photo', log),
    onForeground: shellEvents(win, 'shell:fg', log),
  }
}

function callBridge(win, b, log) {
  if (typeof b.callAvailable !== 'function') return null
  const run = bridgeCaller(b, log)
  return {
    available: () => run('callAvailable') === true,
    micState: () => (typeof b.callMicState !== 'function' ? 'unknown' : run('callMicState') === 'granted' ? 'granted' : 'ask'),
    requestMic: () => run('callRequestMic'),
    openMicSettings: () => typeof b.callOpenMicSettings === 'function' && run('callOpenMicSettings') === true,
    listen: (names, continuous, lang) => {
      const list = typeof names === 'string' ? names : '[]'
      const tag = lang === 'en-US' ? 'en-US' : 'zh-TW'
      if (continuous === true && typeof b.callListenSegmentedLang === 'function') return run('callListenSegmentedLang', list, tag)
      if (continuous !== true && typeof b.callListenLang === 'function') return run('callListenLang', list, tag)
      if (tag !== 'zh-TW') log('外殼太舊，語音輸入語言只能用中文（台灣）')
      return continuous === true && typeof b.callListenSegmented === 'function' ? run('callListenSegmented', list) : run('callListen', list)
    },
    stopListen: () => run('callStopListen'),
    speak: (id, text) => run('callSpeak', String(id), String(text)),
    stopSpeak: () => run('callStopSpeak'),
    end: () => run('callEnd'),
    onEvent: shellEvents(win, 'shell:call', log),
  }
}

export function shellShareText(win, { log = m => console.info('[ASN]', m) } = {}) {
  const b = win?.AsnAndroid
  if (typeof b?.shareText !== 'function') return null
  return async text => {
    let out = null
    try { out = JSON.parse(b.shareText(String(text))) } catch (e) { log(`外殼分享文字出錯或回報看不懂：${e?.message ?? e}`) }
    if (out?.ok === true) return
    log(`外殼分享文字失敗：${out?.error ?? '沒有回報'} ${out?.detail ?? ''}`)
    throw new Error('share_failed')
  }
}

export const VOICES_WAIT_MS = 5000
function readBridge(win, b, { log = m => console.info('[ASN]', m) } = {}) {
  if (typeof b.readAvailable !== 'function') return null
  const run = bridgeCaller(b, log)
  if (run('readAvailable') !== true) return null
  const empty = (why, failed = true) => { log(`念出：取不到聲音清單（${why}）`); return failed ? { voices: [], langs: [], error: why } : { voices: [], langs: [] } }
  const parse = raw => {
    let o = null
    try { o = typeof raw === 'string' ? JSON.parse(raw) : raw } catch (e) { log(`念出：聲音清單看不懂：${e?.message ?? e}`); return null }
    if (!o || !Array.isArray(o.voices)) return o?.error ? { voices: [], langs: [], error: String(o.error) } : null
    return { voices: o.voices.filter(v => v && typeof v.id === 'string'), langs: Array.isArray(o.langs) ? o.langs.filter(x => typeof x === 'string') : [], ...(o.error ? { error: String(o.error) } : {}) }
  }
  const subscribe = shellEvents(win, 'shell:read', log)
  return {
    speak: (id, text, voiceId) => run('readSpeak', String(id), String(text), String(voiceId ?? '')),
    stop: () => run('readStop'),
    onEvent: subscribe,
    voices() {
      const first = run('readVoices')
      if (first === undefined) return Promise.resolve(empty('外殼沒有回應'))
      if (first !== 'pending') { const r = parse(first); return Promise.resolve(r && r.voices.length ? r : r?.error ? empty(r.error) : empty(r ? '清單是空的' : '格式不對', !r)) }
      return new Promise(resolve => {
        const timer = setTimeout(() => { off(); resolve(empty('等太久')) }, VOICES_WAIT_MS)
        const off = subscribe(e => { if (e?.t !== 'read-voices') return; clearTimeout(timer); off(); const r = e.error ? null : parse(e); resolve(r && r.voices.length ? r : empty(e.error || r?.error || (r ? '清單是空的' : '格式不對'), !!(e.error || r?.error || !r))) })
      })
    },
  }
}
