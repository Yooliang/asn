// 測試共用：打本機假 relay 的最小呼叫端，組成 AsnCore 的 transport。
import { FAKE_KEY } from './fake-relay.mjs'
import { nudgeBody } from '../ui/lib/chat/text.mjs'

/** 照後台協定呼叫一次：?action=…、x-relay-key；非 2xx 丟帶 status 的錯誤（不重試、不帶 client_id，那些是 Rust 端的行為） */
export function relayApi(url, key = FAKE_KEY) {
  const base = url.replace(/\/+$/, '')
  return async (action, { method = 'GET', body } = {}) => {
    const res = await fetch(`${base}?action=${action}`, {
      method,
      headers: { 'x-relay-key': key, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    })
    const text = await res.text()
    let data = null
    try { data = JSON.parse(text) } catch { /* 不是 JSON：data 留 null，下面照狀態碼判斷 */ }
    if (!res.ok) throw Object.assign(new Error(`${action} HTTP ${res.status} ${data?.error ?? ''}`.trim()), { status: res.status })
    return data
  }
}

export function httpTransport(url, windowName, key = FAKE_KEY) {
  const api = relayApi(url, key)
  const q = encodeURIComponent(windowName)
  return {
    list: () => api('list'),
    inbox: () => api(`inbox&agent=${q}`),
    ack: ids => api(`ack&agent=${q}`, { method: 'POST', body: { ids } }),
    // 照 Rust 的 build_send_body：震動（nudge:true）的內文由「視窗名」組成，nudge 欄位不送給後端
    send: ({ nudge, ...payload }) => api('send', { method: 'POST', body: nudge ? { ...payload, body: nudgeBody(windowName) } : payload }),
    sentStatus: ids => api('sent_status', { method: 'POST', body: { ids } }).then(r => r?.status ?? []),
    avatar: node => api(`avatar&node=${encodeURIComponent(node)}`),
    setAvatar: avatar => api('set_avatar', { method: 'POST', body: { avatar } }),
  }
}
export const memStore = (init = null) => {
  // patch：跟後端 settings_patch 一樣——只動給的頂層欄位，null＝刪除，其餘原樣保留（#2162 ⑦）；patches 記下每次送來的欄位
  const s = { data: init, saves: 0, patches: [], load: async () => s.data, save: async d => { s.data = JSON.parse(JSON.stringify(d)); s.saves++ },
    patch: async f => { const p = JSON.parse(JSON.stringify(f)); s.patches.push(p); const d = { ...(s.data ?? {}) }; for (const [k, v] of Object.entries(p)) { if (v === null) delete d[k]; else d[k] = v } s.data = d } }
  return s
}
export const sleep = ms => new Promise(r => setTimeout(r, ms))
