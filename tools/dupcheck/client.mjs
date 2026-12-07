// 呼叫後台動作 jev_pair：問「這兩段函式是不是在做同一件事」。
// 題目與門檻由伺服器固定，呼叫端不能帶題目；金鑰（節點金鑰）只放在標頭，任何錯誤訊息與回傳值都不含金鑰。
export const MAX_SOURCE = 4000
export const MAX_NAME = 200
const VERDICTS = ['same', 'diff', 'unsure']

const clip = (s, max) => String(s ?? '').slice(0, max)

/** 網址：relay 的動作都走 ?action=名稱（relay/index.ts）；已經帶 action= 的原樣使用，否則接上 ?action=jev_pair */
export function endpoint(url) {
  const u = String(url ?? '').trim()
  if (/[?&]action=/.test(u)) return u
  return u.replace(/\/+$/, '') + (u.includes('?') ? '&' : '?') + 'action=jev_pair'
}

/** 整理一段：name／file 截到 200，source 截到 4000；回 { part, truncated } */
export function preparePart(x) {
  const source = String(x?.source ?? '')
  const truncated = source.length > MAX_SOURCE
  return { part: { name: clip(x?.name, MAX_NAME), file: clip(x?.file, MAX_NAME), source: source.slice(0, MAX_SOURCE) }, truncated }
}

const scrub = (text, key) => (key ? String(text).split(key).join('***') : String(text))

function fail(message, key, status) {
  const e = new Error(scrub(message, key))
  if (status) e.status = status
  return e
}

/**
 * askPair({ url, key, a, b, fetchImpl }) → { verdict, p, model, status, truncated }
 * 404＝後台沒開或此節點不在白名單；429＝超過次數；400＝輸入不合；其餘當錯誤丟出。
 */
export async function askPair({ url, key, a, b, fetchImpl = globalThis.fetch }) {
  if (!url || !key) throw fail('缺少後台網址或金鑰', key)
  const pa = preparePart(a)
  const pb = preparePart(b)
  let res
  try {
    res = await fetchImpl(endpoint(url), {
      method: 'POST',
      headers: { 'x-relay-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ a: pa.part, b: pb.part }),
    })
  } catch (err) {
    throw fail(`連不上後台：${err?.message ?? err}`, key)
  }
  const status = res.status
  if (status === 404) throw fail('後台沒開或這個節點不在白名單（找領隊）', key, status)
  if (status === 429) throw fail('已超過次數上限', key, status)
  if (status === 400) throw fail('後台說輸入不合（400）', key, status)
  if (status !== 200) throw fail(`後台回應錯誤（${status}）`, key, status)
  let j
  try { j = await res.json() } catch { throw fail('後台回應不是 JSON', key, status) }
  if (!j || !VERDICTS.includes(j.verdict)) throw fail('後台回應格式不對（verdict）', key, status)
  const p = typeof j.p === 'number' ? j.p : null
  return { verdict: j.verdict, p, model: typeof j.model === 'string' ? j.model : '', status, truncated: pa.truncated || pb.truncated }
}
