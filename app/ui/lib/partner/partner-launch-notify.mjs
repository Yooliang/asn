import { isValidModelId } from '../launch/model-id.mjs'
import { STUCK_SCREENS } from '../launch/stuck-screens.mjs'
import { plainMessage } from '../notice/plain-errors.mjs'
import { LAUNCH_GIVE_UP_MS } from '../mobile/mobile-launch.mjs'
import { sameAsCurrentName } from '../partner-id.mjs'
import { modernPageNames } from './partner-launch-ui.mjs'

export const BACKGROUND_LAUNCH_TIMEOUT_MS = 30_000
export const FIRST_MESSAGE_POLL_MS = 1000

function trustAskText(profileId) {
  if (profileId === 'claude') {
    const { yes } = STUCK_SCREENS.find(s => s.code === 'trust').confirm
    return `Claude 第一次問「是否信任此資料夾」。請到 ASN 打開這個夥伴的終端，選「${yes}」`
  }
  if (profileId === 'codex') return 'Codex 第一次問是否信任此資料夾。請到 ASN 打開這個夥伴的終端確認'
  return '第一次問是否信任此資料夾。請到 ASN 打開這個夥伴的終端確認'
}

export function initialMessageDropped(opened, request, typed) {
  if (opened?.initial_dropped) return true
  return String(typed ?? '').trim() !== '' && String(request?.first_message ?? '').trim() === ''
}

export function existingPartnerNoticeText(partnerName, reason, initialDropped = false, modelNote = '', hint = '') {
  const name = String(partnerName ?? '').trim() || '夥伴'
  const why = String(reason ?? '').trim()
  const tip = String(hint ?? '').trim()
  const reached = tip ? `「${name}」已經在跑，沒有另外開新的。${tip}。` : `「${name}」已經在跑，已切到前景。`
  const base = why ? `「${name}」已經在跑，沒有另外開新的。切到前景沒成功：${why}` : reached
  const withDropped = initialDropped ? `${base}
開場訊息沒有送出。` : base
  const note = String(modelNote ?? '').trim()
  return { title: '夥伴已在跑', body: note ? `${withDropped}\n${note}。` : withDropped }
}

/**
 * 選了型號卻沒有套用（Codex 接續舊對話時沿用原本的型號，#2353 第④階段）：後端在開窗結果帶一句白話（model_note），照既有的開窗提示顯示。
 * base＝同一次開窗已經有的另一則提示（例如「已改用一般視窗」），有就把這句接在後面，不讓兩則互相蓋掉
 */
export function modelNotAppliedNoticeText(partnerName, modelNote, base = null) {
  const name = String(partnerName ?? '').trim() || '夥伴'
  const note = String(modelNote ?? '').trim()
  if (base) return note ? { title: base.title, body: `${base.body}\n${note}。` } : base
  return { title: '型號沒有套用', body: `「${name}」${note}。` }
}

export function firstMessageNotSentNoticeText(partnerName, detail = '') {
  const name = String(partnerName ?? '').trim() || '夥伴'
  const why = String(detail ?? '').trim()
  return {
    title: '第一句話沒有送出',
    body: why
      ? `「${name}」已經開好了，但第一句話沒有送出（${why}）。請打開它的對話，自己再送一次。`
      : `「${name}」還沒上線，第一句話沒有送出。等它上線後，請打開它的對話，自己再送一次。`,
  }
}

export async function waitForNewPartner(find, { now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const stop = now() + LAUNCH_GIVE_UP_MS
  let target = find()
  while (!target && now() < stop) {
    await sleep(FIRST_MESSAGE_POLL_MS)
    target = find()
  }
  return target ?? null
}

export function createFirstMessages({ wait = waitForNewPartner } = {}) {
  let waiting = []
  return async ({ name, text, find, deliver }) => {
    for (const w of waiting) if (sameAsCurrentName({ agent: w.agent }, name)) w.replaced = true
    waiting = waiting.filter(w => !w.replaced)
    if (!text) return null
    const mine = { agent: name, replaced: false }
    waiting.push(mine)
    const target = await wait(() => (mine.replaced ? mine : find()))
    waiting = waiting.filter(w => w !== mine)
    return mine.replaced ? null : deliver(target)
  }
}

export async function sendFirstMessageOrNotice({ target, name, text, send, show }) {
  if (!target) {
    console.info('[ASN] 剛開的夥伴一直沒上線（或同名不只一位），第一句話沒有送出', name)
    show(firstMessageNotSentNoticeText(name))
    return { ok: false }
  }
  try {
    const r = await send(target.id, text)
    if (!r?.ok) {
      console.warn('[ASN] 第一句話送出失敗', name, String(r?.error ?? ''))
      show(firstMessageNotSentNoticeText(name, plainMessage(r?.error)))
      return r ?? { ok: false }
    }
    return r
  } catch (e) {
    console.warn('[ASN] 第一句話送出失敗', name, String(e?.message ?? e))
    show(firstMessageNotSentNoticeText(name, plainMessage(e)))
    return { ok: false, error: e }
  }
}

export function launchFailedNoticeText(partnerName, detail) {
  const name = String(partnerName ?? '').trim() || '夥伴'
  const reason = modernPageNames(String(detail ?? '').trim()) || '原因不明'
  return {
    title: '開新夥伴失敗', hideLogPath: true,
    body: `「${name}」沒有成功啟動。\n${reason}\n詳細原因寫在那台電腦的記錄檔裡。`,
  }
}

/**
 * 別台開好了、而且那台回報了實際採用的型號（launches[].model_used，#2355 D8）：挑出來給「開好了」的通知。
 * 沒有 model_used 的（沒指定型號、或那台沒回報）不挑——沒有東西可講，也絕不拿使用者選的值頂替。
 */
export function collectLaunchModelUsed(launches, track) {
  const byId = new Map((track ?? []).map(t => [t.id, t]))
  const out = []
  for (const row of launches ?? []) {
    if (row?.status !== 'ok' || typeof row.model_used !== 'string') continue
    const modelUsed = row.model_used.trim()
    if (!isValidModelId(modelUsed)) continue
    out.push({ id: row.id, node: byId.get(row.id)?.node ?? '', name: byId.get(row.id)?.name ?? row.name ?? '', modelUsed })
  }
  return out
}

export function termServiceTrustNoticeText(partnerName, profileId = '') {
  const name = String(partnerName ?? '').trim() || '夥伴'
  return {
    title: '新夥伴還沒上線',
    body: `「${name}」開在終端服務裡，一直沒上線，可能卡在 ${trustAskText(profileId)}；詳細原因可以看記錄檔。`,
  }
}

export function findInvisibleLaunchTimeouts(pending, still, now, selfNode, timeoutMs = BACKGROUND_LAUNCH_TIMEOUT_MS) {
  const live = new Set(still)
  const out = []
  for (const p of pending) {
    if (!live.has(p)) continue
    if (p.launchInTermService !== true || p.node !== selfNode) continue
    if (p.trustRestored) continue
    if (now - (p.launchSince ?? 0) <= timeoutMs) continue
    out.push(p)
  }
  return out
}

/** 從 launchers 輪詢結果挑出失敗列（需對照追蹤中的 id→名字） */
export function collectLaunchFailures(launches, track) {
  const byId = new Map((track ?? []).map(t => [t.id, t]))
  const out = []
  for (const row of launches ?? []) {
    if (row.status !== 'failed' || row.cancel_outcome === 'closed' || row.cancel_outcome === 'gone') continue
    const t = byId.get(row.id)
    out.push({ id: row.id, name: t?.name ?? row.name ?? '', detail: row.detail ?? '' })
  }
  return out
}

export function shouldActOnLaunchTimeout({ watching }) {
  return watching !== true
}
