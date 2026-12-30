import { AsnDialog } from '../core/dialog.mjs'
import { sendPartnerOp } from '../core/client-id.mjs'
import { AsnActions, AsnButton, AsnNote, AsnStatus } from '../core/ui-kit.mjs'
import { notify } from '../notice/notify.mjs'
import { machinesByNode } from '../mobile/mobile-launch.mjs'
import { createPollMemory } from './poll-trouble.mjs'
import { opShare } from './op-share.mjs'
import { closedOnRoster } from './roster-look.mjs'
import { PARTNER_NAME_MAX } from './partner-name.mjs'
import { launchersErrorText } from '../launch/launcher-poll.mjs'
import { ADOPT_ACK, PI_ADOPT_ACK, LOST_TEXT, INTERRUPT_OP, NEW_CHAT_OP, OP_LABEL, OP_POLL_MS, OP_PROGRESS_TEXT, PI_MODEL_PICK_ERR, PI_MODEL_REMOTE_NOTE, SELF_PULL_LABEL, buildOpRequest, dialogEngine, isLocalOp, infoRows, isRetryUseless, opAsk, opErrorText, opFormError, opNotSentView, opProgressView, piModelChoices, sameAsk, selfPullPid } from './partner-ops.mjs'
import { cleanPiModels } from '../launch/pi-models.mjs'
import { runArchive } from './archive.mjs'
import { MODEL_NOTE, clearRun, moveRun, opLineNote, runBanner, runFor, setRun } from '../mobile/mobile-ops.mjs'
import { switchModelsFor } from '../launch/model-catalog.mjs'
import { createModelSwitcher } from '../launch/model-switch.mjs'
import { createModelLoader } from '../launch/local-models.mjs'
import { TakeoverElsewhere, showTakeoverElsewhere } from './takeover.mjs'
import { isWeb } from '../../shells/current-shell.mjs'
import { t } from '../i18n/t.mjs'

const errText = e => String(e?.message ?? e ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || '原因不明'
const rawText = e => String(e?.message ?? e ?? '').trim() || '原因不明'

export async function loadOpsContext(api, selfNode = '') {
  const out = { machines: {}, loaded: false, signedIn: null, checking: false, authError: '', loadError: '', webShell: isWeb, selfNode, localOps: typeof api?.partnerOpLocal === 'function' }
  try {
    const st = await api.authStatus?.()
    if (st && typeof st.signed_in === 'boolean') out.signedIn = st.signed_in
    else out.authError = '沒有收到回應'
  } catch (e) { out.authError = errText(e) }
  // 查不到的原因只寫使用者能做什麼（#380：不在畫面秀「HTTP 403」）；原文進 console
  try { out.machines = machinesByNode(await api.launchers()); out.loaded = true } catch (e) { console.info('[ASN] 查電腦設定失敗', errText(e)); out.loadError = launchersErrorText(e) }
  return out
}

const REPORTED = ['ok', 'failed', 'unconfirmed']
const failView = text => ({ phase: 'failed', done: true, text: `沒有成功：${text}` })

async function stillGoing(sent, op, readRow, now, onlyFollow) {
  if (!sent) return null
  let lost = false
  const row = await readRow(sent.opId).catch(e => { lost = true; console.info(onlyFollow ? '[ASN] 查不到原本那次操作的狀態，先照進行中接著查' : '[ASN] 查不到原本那次操作的狀態，照常送出', op, rawText(e)); return null })
  if (lost && onlyFollow) return { ...sent, row: null }
  return row && !opProgressView(row, { op, sentAt: sent.sentAt, now: now() }).done ? { ...sent, row } : null
}

export async function runPartnerOp(api, friend, op, input, { onUpdate = () => {}, cancelled = () => false, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), pollMs = OP_POLL_MS, follow = null, onSend = () => {}, onlyFollow = false, handing = () => false, selfNode = '' } = {}) {
  const local = isLocalOp(friend, op, { selfNode, localOps: typeof api?.partnerOpLocal === 'function' })
  const readRow = async id => id.startsWith('local-') && typeof api.partnerOpLocalStatus === 'function' ? api.partnerOpLocalStatus(id) : ((await api.partnerOps([id]))?.ops ?? []).find(o => o?.id === id)
  const before = follow ? await stillGoing(await follow(), op, readRow, now, onlyFollow) : null
  if (onlyFollow && !before) return null
  const wanted = opAsk(friend, op, input), ask = before ? before.ask : wanted
  if (!onlyFollow && !sameAsk(ask, wanted)) { const v = opNotSentView(op); onUpdate(v); return v }
  const sentAt = before?.sentAt ?? now()
  let id = before?.opId ?? ''
  onSend(id, sentAt, ask)
  if (!before) try { id = (local ? await api.partnerOpLocal({ ...buildOpRequest(friend, op, input), name: friend.agent }) : await sendPartnerOp(buildOpRequest(friend, op, input), body => api.partnerOp(body)))?.id ?? '' } catch (e) {
    console.info('[ASN] 夥伴操作送出失敗', op, rawText(e))
    const v = failView(opErrorText(e, { handing: handing() }))
    if (isRetryUseless(e)) v.noRetry = true
    onUpdate(v); return v
  }
  if (!id) { const v = failView('送出失敗，請稍後再試'); onUpdate(v); return v }
  if (!before) onSend(id, sentAt, ask)
  onUpdate(opProgressView(before?.row ?? null, { op, sentAt, now: now() }))
  const poll = createPollMemory()
  for (;;) {
    await sleep(pollMs)
    if (cancelled()) return null
    const row = await poll.read(() => readRow(id))
    let v = opProgressView(row ??{ status: 'pending' }, { op, sentAt, now: now(), device: friend?.device })
    if (poll.blind()) {
      if (v.done) v = { phase: 'failed', done: true, text: LOST_TEXT, noRetry: true }
      else v.text = poll.note(v.text)
    }
    if (op === 'close' && v.done && !REPORTED.includes(row?.status)) {
      const result = await closedOnRoster(friend)
      if (result) { console.info('[ASN] close: no report, roster says closed', row?.status ?? 'none'); v = opProgressView({ status: 'ok', result }, { op }) }
    }
    if (op === 'info' && row?.status === 'ok') { v.rows = infoRows(row.result, friend); v.result = row.result }
    if (v.done && v.phase !== 'done') console.info('[ASN] 夥伴操作失敗', op, v.phase, rawText(row?.detail ?? row?.status ?? '等太久沒有結果'), poll.fails ? `最後一次查詢失敗：${poll.why}` : '')
    if (v.done && v.log?.length) console.info('[ASN] 夥伴操作結果', op, v.log.map(rawText).join('；'))
    onUpdate(v)
    if (v.done) return v
  }
}

// 就地進度要跑的動作：一般夥伴操作走 runPartnerOp，封存／取消封存走 runArchive，兩者都回同一種 view，這樣手機的封存失敗也能「重試」。
// onArchived(r)：封存結果出來時的畫面副作用（重新拉名單、名單上方一行字），由各頁面傳入
export const makeOpRun = ({ onArchived = async () => {}, archive = runArchive } = {}) => async (api, friend, op, input, h = {}) => {
  if (op !== 'archive' && op !== 'unarchive') return runPartnerOp(api, friend, op, input, h)
  const r = await archive(api, friend, op === 'archive')
  if (!r.ok) console.info('[ASN] 封存失敗', op, r.text)
  await onArchived(r)
  const v = { phase: r.ok ? 'done' : 'failed', done: true, text: r.text }
  if (!r.ok) v.noRetry = true // 與電腦同一種句子：夥伴名＋原因，不叫人再按一次（原因多半不是按一次就會好）
  h.onUpdate?.(v)
  return v
}

const PAGE_ONLY_OPS = ['archive', 'unarchive']

const handingCounts = new Map()
export const sharedHanding = {}
const bumpHanding = (id, delta, handing) => {
  const n = (handingCounts.get(id) ?? 0) + delta
  if (n > 0) { handingCounts.set(id, n); handing[id] = true }
  else { handingCounts.delete(id); delete handing[id] }
}

export const pageFlights = new Map()
let flightSerial = 0

export function createOpRunner({ api, state, selfNode = () => '', flights = new Map(), share = flights === pageFlights ? opShare : null, onDone = () => {}, onRecord = () => {}, failInBar = null, run = runPartnerOp, setTimer = (f, ms) => setTimeout(f, ms), clearTimer = t => clearTimeout(t), now = Date.now } = {}) {
  if (state) state.handing = sharedHanding
  const barOk = (friend, op) => typeof failInBar === 'function' && !PAGE_ONLY_OPS.includes(op) && failInBar(friend, op) === true
  const reqs = new Map()
  const timers = new Map()
  const due = new Map()
  const token = new Map()
  const shown = new Map()
  let current = null
  const holding = new Set()
  let restored = share ? share.list().filter(e => e.opId) : []
  const dropTimer = id => { if (timers.has(id)) { clearTimer(timers.get(id)); timers.delete(id) } due.delete(id) }
  const arm = (id, ms) => {
    if (holding.has(id)) { due.set(id, { at: now() + ms, held: ms }); return }
    due.set(id, { at: now() + ms, held: null }); timers.set(id, setTimer(() => { timers.delete(id); due.delete(id); dismiss(id); lookBack(shown.get(id)?.over) }, ms))
  }
  const shows = flight => token.get(flight.id) === flight.mine && current === flight.id
  const viewer = {
    put: flight => { if (flight.last && shows(flight)) state.runs = setRun(state.runs, flight.id, flight.last) },
    hide: (flight, view) => { const ms = runBanner({ view }).hideMs; if (shows(flight) && ms > 0) arm(flight.id, ms) },
    fail: (flight, view) => {
      if (!shows(flight)) return false
      const { friend, op } = flight.req
      if (!barOk(friend, op)) { state.runs = clearRun(state.runs, flight.id); return false }
      state.runs = setRun(state.runs, flight.id, { ...flight.last, view })
      viewer.hide(flight, view)
      return true
    },
    done: (flight, view) => { viewer.hide(flight, view); if (view.phase === 'done') onDone({ op: flight.req.op, view, friend: flight.req.friend, input: flight.req.input }) },
  }
  function watchFlight(flight) {
    flight.waiting = false
    flight.viewers.add(viewer)
    showOnly(flight.id)
    dropTimer(flight.id)
    token.set(flight.id, flight.mine)
    shown.set(flight.id, flight)
    reqs.set(flight.id, flight.req)
    viewer.put(flight)
  }
  const lookBack = flight => { if (flight && flights.get(flight.id)?.get(flight.req.op) === flight) watchFlight(flight) }
  function refuse(over, friend, op, input) {
    const mine = ++flightSerial, view = opNotSentView(op)
    const flight = { id: friend.id, mine, over, last: { op, name: friend.nick || friend.agent || '', view, seq: mine }, viewers: new Set(), req: { friend, op, input: { ...input } } }
    watchFlight(flight)
    settle(flight, view)
    if (!runFor(state.runs, flight.id)) lookBack(over)
    return view
  }
  async function start(friend, op, input, from = null) {
    const id = friend.id
    const doing = flights.get(id) ?? flights.set(id, new Map()).get(id)
    const same = doing.get(op)
    const ask = from ? from.ask : opAsk(friend, op, input)
    if (same && !sameAsk(same.ask, ask)) return refuse(same, friend, op, input)
    if (same) { watchFlight(same); return same.done }
    const flight = { id, ask, mine: ++flightSerial, last: null, viewers: new Set(), req: { friend, op, input: { ...input } } }
    doing.set(op, flight)
    flight.done = go(friend, op, input, flight, from)
    try { return await flight.done } finally { doing.delete(op) }
  }
  function resume(friends) {
    const list = Array.isArray(friends) ? friends : []
    restored = restored.filter(e => {
      const friend = list.find(f => f?.id === e.friendId)
      if (!friend) return true
      if (share.find(e.friendId, e.what)?.opId === e.opId && !flights.get(e.friendId)?.has(e.what)) void start(friend, e.what, {}, e)
      return false
    })
  }
  function showOnly(id) {
    for (const other of Object.keys(state.runs ?? {})) if (other !== id) { dropTimer(other); holding.delete(other); state.runs = clearRun(state.runs, other) }
    current = id
  }
  async function go(friend, op, input, flight, from) {
    const id = friend.id
    if (from) Object.assign(flight, { waiting: true }).viewers.add(viewer)
    else watchFlight(flight)
    const seq = flight.mine
    const name = friend.nick || friend.agent || ''
    const put = view => {
      if (view?.phase === 'failed') return
      flight.last = { op, name, view, seq }
      if (flight.waiting && !state.runs?.[current]) watchFlight(flight)
      for (const w of flight.viewers) w.put(flight)
    }
    if (!from) put(opProgressView(null, { op }))
    if (op === 'handover') bumpHanding(id, 1, state.handing)
    let v
    let opId = from?.opId ?? ''
    const tell = share && !PAGE_ONLY_OPS.includes(op) ? e => share.tell({ friendId: id, what: op, ...e }) : null
    const across = tell ? { follow: from ? async () => from : share.find(id, op) ? () => share.sentOne(id, op) : null, onSend: (x, sentAt, ask) => { opId = x; tell({ opId, sentAt, ask }) }, onlyFollow: Boolean(from) } : {}
    const handing = () => op === 'handover' || Boolean(state.handing?.[id]) || Boolean(share?.find(id, 'handover')?.opId)
    try { v = await run(api, friend, op, input, { onUpdate: put, handing, selfNode: typeof selfNode === 'function' ? selfNode() : selfNode, ...across }) } finally {
      if (op === 'handover') bumpHanding(id, -1, state.handing)
      tell?.({ opId, done: true })
    }
    if (v) settle(flight, v, opId)
    return v
  }
  function settle(flight, v, opId = '') {
    const { id, mine: seq, req: { friend, op } } = flight, name = friend.nick || friend.agent || ''
    const rec = opLineNote({ op, name, seq, view: v })
    const rid = rec?.rid ?? opId
    if (rec?.record === true) onRecord({ friendId: id, text: rec.recText ?? rec.text, tone: v.phase === 'failed' ? 'fail' : 'ok', key: 'op', look: 'event', ...(rid ? { rid } : {}) })
    if (v.phase === 'failed') {
      if ([...flight.viewers].map(w => w.fail(flight, v)).some(Boolean)) return
      const b = runBanner({ view: v })
      notify('page_failed', { text: name ? `${name}：${b.text}` : b.text })
      return
    }
    for (const w of flight.viewers) w.done(flight, v)
  }
  function dismiss(id) { holding.delete(id); dropTimer(id); token.set(id, ++flightSerial); state.runs = clearRun(state.runs, id) }
  const retry = id => { const r = reqs.get(id); return r ? start(r.friend, r.op, r.input) : Promise.resolve(null) }
  function hold(id) {
    holding.add(id)
    const d = due.get(id)
    if (!d || d.held !== null) return
    clearTimer(timers.get(id)); timers.delete(id)
    due.set(id, { at: d.at, held: Math.max(0, d.at - now()) })
  }
  function release(id) {
    holding.delete(id)
    const d = due.get(id)
    if (!d || d.held === null) return
    arm(id, d.held)
  }
  // 改名成功：進度、重試用的內容、倒數都跟著新位址走（舊位址那格清掉），按住暫停才找得到
  function move(from, to) {
    if (from === to) return
    if (current === from) current = to
    const d = due.get(from), wasHeld = holding.has(from)
    dropTimer(from); holding.delete(from)
    if (reqs.has(from)) { reqs.set(to, reqs.get(from)); reqs.delete(from) }
    if (token.has(from)) { token.set(to, token.get(from)); token.delete(from) }
    state.runs = moveRun(state.runs, from, to)
    if (wasHeld) holding.add(to)
    if (d) arm(to, d.held ?? Math.max(0, d.at - now()))
  }
  const onRun = friendOf => e => { void start(friendOf(), e.op, e.input) }
  return { start, resume, retry, dismiss, hold, release, move, onRun, runFor: id => runFor(state.runs, id) }
}

export const PartnerOpStrip = {
  name: 'PartnerOpStrip',
  props: { runner: { type: Object, required: true }, runs: { type: Object, required: true }, only: { type: String, default: '' } },
  setup(props) {
    const { computed } = globalThis.Vue
    const items = computed(() => Object.entries(props.runs ?? {}).filter(([id]) => !props.only || id === props.only).map(([id, r]) => ({ id, name: r.name, b: runBanner(r) })).filter(x => x.b))
    return { items, hold: id => props.runner.hold(id), release: id => props.runner.release(id) }
  },
  template: `
<div class="op-strip" v-if="items.length" role="status">
  <div class="op-strip-row" v-for="it in items" :key="it.id" :class="'is-' + it.b.phase" @mouseenter="hold(it.id)" @mouseleave="release(it.id)">
    <span class="op-strip-tx"><b v-if="it.name">{{ it.name }}：</b>{{ it.b.text }}</span>
    <i class="op-strip-bar" v-if="!it.b.done" aria-hidden="true"></i>
  </div>
</div>`,
}

// 各動作的對話框文字（給人看；device＝設備名）。confirm＝要先確認；auto＝不用確認直接送出
/**
 * 哪一家的內建通道工作者，切換模型時要向這台電腦讀清單（#2355）：只有 Gemini（agy）、而且工作者就在這台；Grok 沒有清單（D6）＝手動輸入。
 * 回廠牌代號（給 agent_models）；不用讀回空字串。
 */
export function acpListVendor(friend, { selfNode = '', canRead = true } = {}) {
  return acpListWhere(friend, { selfNode, canReadLocal: canRead }) === 'local' ? 'gemini' : ''
}

/**
 * 清單向哪裡讀（#2355 P4）：工作者就在這台＝'local'（本機命令 agent_models）；在別台＝'remote'（那台回報的摘要，經後台 launchers）；
 * 不是 Gemini 內建通道（Grok 沒有清單）、不知道這台是哪一台、或讀的管道沒有（手機沒有本機命令）＝''（輸入框）。
 */
export function acpListWhere(friend, { selfNode = '', canReadLocal = true, canReadRemote = false } = {}) {
  if (dialogEngine(friend) !== 'acp' || String(friend?.engine ?? '').toLowerCase() !== 'gemini' || !selfNode) return ''
  if (friend?.node === selfNode) return canReadLocal ? 'local' : ''
  return canReadRemote ? 'remote' : ''
}

/**
 * 內建通道工作者「切換模型」的清單：list 是向本機讀到的（modelState 的 models，#2355）；沒有（grok、別台、讀不到）＝空陣列＝手動輸入。
 * selected：目前的模型在清單裡就選它，否則第一個。回 { models, selected }
 */
export function acpSwitchChoices(friend, { list = [] } = {}) {
  if (dialogEngine(friend) !== 'acp') return { models: [], selected: '' }
  const models = Array.isArray(list) ? list : []
  const cur = String(friend?.model ?? '')
  return { models, selected: models.some(m => m.id === cur) ? cur : (models[0]?.id ?? '') }
}

export function opDialogText(op, name, device = '', engine = 'claude', { hasList = false, elsewhere = true } = {}) {
  const where = device ? `在「${device}」上的` : ''
  const title = { info: `${name} 的詳情`, rename: '改名', close: '關閉視窗', handover: '換班接手', resume: '喚醒', restart: '重開' }[op] ?? OP_LABEL[op] ?? ''
  switch (op) {
    case 'model': if (engine === 'acp') return {
      title, lead: hasList ? `要把「${name}」${where}內建通道的工作者換成哪個模型？` : `要把「${name}」${where}內建通道的工作者換成哪個模型？請輸入模型代號，例如 grok-4.6 或 gemini-3.8-flash-high。`, ok: '切換', auto: false, placeholder: '例如 grok-4.6',
      points: ['只能選這個工作者列得出來的模型；不在清單裡會被拒絕，並列出可以選的', 'Grok 直接換，不會重開；Gemini 會帶同一段對話短暫重開（幾秒）', '工作者正在處理信件時不能換，等它做完再試', '選好的會記下來，重開 ASN 也照新的模型'],
    }
    if (engine === 'claude') return { title, lead: '', points: [], ok: '切換', auto: false }
    return {
      title, lead: `要把「${name}」${where}視窗的模型換成哪一個？可以只寫模型，或寫「提供者/模型」，例如 anthropic/claude-sonnet-5。`, ok: '切換', auto: false,
      points: ['只換這個視窗目前用的模型，視窗不會關，對話保留', 'pi 正在工作時會先排隊，做完這一輪就換'],
    }
    case 'rename': return {
      title, lead: `要把「${name}」改成什麼名字？名字只能用英數、連字號、中文，1～${PARTNER_NAME_MAX} 字，不能以連字號開頭。`, ok: '改名', auto: false,
      points: engine === 'pi' ? ['視窗不會關，對話保留；pi 重開、接回同一段對話後名字還在', 'pi 正在工作時會先排隊，做完這一輪就改', '要新版的 pi ASN 擴充；舊的會請你先更新']
        : engine === 'acp' ? ['對話保留，工作者會短暫重開（幾秒）', '寄給舊名字的信，7 天內會轉給新名字', '正在處理信件時不能改，等它做完再試'] : [],
    }
    case 'close': if (engine === 'acp') return { title, lead: `要關閉「${name}」${where}內建通道的工作者嗎？會結束它的程序，這次不再收信；名單上留著、顯示「已停止」，按「重開」或重啟 ASN 後會恢復。`, points: [], ok: '關閉視窗', auto: false }
      return { title, lead: `關掉「${name}」${where}視窗？對話記錄會留著。`, points: [], ok: '關閉視窗', auto: false }
    case 'restart': return { title, lead: `要重開「${name}」${where}內建通道的工作者嗎？會先結束它的程序，再由 ASN 重新啟動，對話會保留。`, points: [], ok: '重開', auto: false }
    case NEW_CHAT_OP: return { title, lead: t('partner.new_chat_ask', { name }), points: [t('partner.new_chat_forget'), t('partner.new_chat_mail'), t('partner.new_chat_fix')], ok: OP_LABEL[NEW_CHAT_OP], auto: false }
    case INTERRUPT_OP: return { title, lead: t('partner.interrupt_ask', { name }), points: [t('partner.interrupt_kept'), t('partner.interrupt_queue'), t('partner.interrupt_sender')], ok: OP_LABEL[INTERRUPT_OP], auto: false }
    case 'handover': if (engine === 'self_pull') return {
      title: SELF_PULL_LABEL, lead: `要把${where}「${name}」這個 Gemini 視窗接進收發室嗎？請給它一個名字。`, ok: SELF_PULL_LABEL, auto: false,
      points: ['接進來後，在這個 Gemini 視窗裡跑 asn-cli 就能用這個名字寄信、收信', '別人寄給它的信不會自動送進去，要它自己收；寄件人會收到「對方要自己收信，可能比較晚看到」', '關掉這個 Gemini 視窗就不算了，下次開要再接一次'],
    }
    if (engine === 'pi_adopt') return {
      title: '接手', lead: `要讓 ASN 接手${where}「${name}」這個 pi 的對話嗎？之後可以從名單收信、改名、切換模型。`, ok: '接手', auto: false, ack: PI_ADOPT_ACK, danger: true,
      points: ['會先關掉原本的 pi（終端機留著），再用同一段對話開一個由 ASN 管理的 pi', '外面開的 pi 沒有 ASN 的擴充，ASN 看不到它忙不忙。它如果正在回覆或跑工具，這一輪會直接中斷，請先確認它閒著', '只有原本啟動時給的型號與供應商會帶過來。其他啟動參數（外掛、技能、系統提示、思考程度、工具清單、金鑰、第一句話與檔案、信任資料夾的選擇）和原本終端機裡設的環境變數都不會帶過來，要的話接手後自己再設', 'ASN 會找出這個 pi 正在用的那一段對話；找不到或不只一段就不會接手，什麼都不關', '剛開還沒講過話的 pi 找不到對話，請先在 pi 裡講一句再試', '新的 pi 名字是「pi-資料夾名」，接手後可以再改名', '如果新的沒開起來，對話檔還在，結果會附上手動接回的指令'],
    }
    if (engine === 'adopt') return {
      title: '接手', lead: `要讓 ASN 的 Grok 工作者接手${where}「${name}」的對話嗎？`, ok: '接手', auto: false, ack: ADOPT_ACK,
      points: ['ASN 會找出這個 grok 正在用的那一段對話，找不到或不只一段就不會接手，並告訴你原因', '另外開一個專屬的 Grok 工作者載入同一段對話，之後寄給它的信會接在這段對話後面，回覆照一般工作者寄回', '接手後請先關掉終端機那個 grok，兩邊同時用同一段對話可能互相覆蓋', 'ASN 不會替你關掉終端機裡的 grok'],
    }
    return engine === 'acp' ? {
      title, lead: t('partner.handover_bg_ask', { name }), ok: '開始換手', auto: false,
      points: [t('partner.handover_bg_write'), t('partner.handover_bg_new'), t('partner.handover_bg_fail'), ...(elsewhere ? [t('partner.handover_bg_old_pc')] : [])],
    } : {
      title, lead: `要讓「${name}」${where}視窗換班接手嗎？`, ok: '開始換手', auto: false,
      points: ['通知它該換手了：手上有子代理就讓它做完收尾，再把交接寫到一個檔案，要寫到接手的人不用回頭問（最多等 3 小時，寫完才往下走，不用再按任何東西；等到上限還沒寫完就不換班，舊視窗不會被自動關掉）', '寫完才關掉它的視窗；真的卡住不想等，可以從選單按「關閉視窗」', '用同一個名字開一個新的，新夥伴會先讀交接檔和前任最後的對話紀錄，接著把工作做下去'],
    }
    case 'resume': return { title, lead: `叫醒「${name}」${where}視窗，接回原本的對話。`, points: [], ok: '喚醒', auto: true }
    default: return { title, lead: '', points: [], ok: '確定', auto: op === 'info' }
  }
}

const OP_STATUS_KIND = Object.freeze({ sent: 'busy', working: 'busy', done: 'ok', failed: 'fail' })
export const opStatusKind = view => OP_STATUS_KIND[view?.phase] ?? ''

export const PartnerOpDialog = {
  name: 'PartnerOpDialog',
  components: { TakeoverElsewhere, AsnDialog, AsnActions, AsnButton, AsnNote, AsnStatus },
  props: {
    friend: { type: Object, required: true },
    op: { type: String, required: true },
    api: { type: Object, required: true },
    item: { type: Object, default: null },   // menuItems 的那一項（反灰就不送出）
    // 這台電腦自己的 pi 模型清單（async () => pi_models 的回應）。只有這個 pi 視窗在本機時才給；沒給＝退回輸入框（#443）
    piModels: { type: Function, default: null },
    selfNode: { type: String, default: '' },   // 這台電腦的節點：「接進收發室」只能接自己這台的視窗
    taken: { type: Array, default: () => [] },  // 名單上這台電腦已經用掉的名字（視窗、pi、夥伴紀錄）：「接進收發室」撞名檢查
  },
  emits: ['close', 'done', 'launch-new', 'run', 'pick-model'],
  setup(props, { emit }) {
    const { ref, reactive, computed, onMounted, onBeforeUnmount } = globalThis.Vue
    const name = props.friend.agent || props.friend.nick
    // 內建通道（Gemini）的型號清單：工作者在這台就向本機讀；在別台就讀那台回報的摘要（向後台問 launchers）；沒有清單的（Grok）退回輸入框（#2355）
    const acpWhere = props.op === 'model' ? acpListWhere(props.friend, { selfNode: props.selfNode, canReadLocal: typeof props.api?.agentModels === 'function', canReadRemote: typeof props.api?.launchers === 'function' }) : ''
    const acpVendor = acpWhere ? 'gemini' : ''
    const fetchRemoteLauncher = async () => machinesByNode(await props.api.launchers())[props.friend.node]?.launcher ?? null
    const acpView = reactive({ models: [], note: '', canRetry: false, retryLabel: '' })
    const acpModels = computed(() => acpView.models)
    const text = computed(() => opDialogText(props.op, name, props.friend.device, dialogEngine(props.friend), { hasList: acpView.models.length > 0, elsewhere: !props.selfNode || props.friend.node !== props.selfNode }))
    const form = reactive({ newName: name, note: '', ack: false, model: '' })
    const acpLoader = acpVendor ? createModelLoader({
      where: acpWhere, fetch: acpWhere === 'remote' ? fetchRemoteLauncher : a => props.api.agentModels(a), vendorLabel: v => (v === 'gemini' ? 'Gemini' : v),
      onChange: (_v, view) => {
        Object.assign(acpView, { models: view.models, note: view.note, canRetry: view.canRetry && !view.loading, retryLabel: view.retryLabel || '' })
        if (view.models.length && !view.models.some(m => m.id === form.model)) form.model = acpSwitchChoices(props.friend, { list: view.models }).selected
      },
    }) : null
    const reloadAcp = () => { if (acpLoader) void acpLoader.load(acpVendor, { force: true }) }
    const st = reactive({ phase: 'form', error: '', busy: false, view: null })
    // pi 切換模型的下拉選單：查得到清單才用（null＝還在查或查不到，畫輸入框）
    const isPiModel = props.op === 'model' && dialogEngine(props.friend) === 'pi'
    const pi = reactive({ groups: null, loading: isPiModel && Boolean(props.piModels) })
    const piNote = computed(() => (isPiModel && !pi.loading && !pi.groups ? PI_MODEL_REMOTE_NOTE : ''))
    async function loadPiModels() {
      try {
        const c = piModelChoices(switchModelsFor('pi', { piModels: cleanPiModels(await props.piModels()) }), props.friend.model)
        if (c.groups.length) { pi.groups = c.groups; form.model = c.selected }
      } catch (e) { console.info('[ASN] 查 pi 模型清單失敗，改用輸入框', e?.message ?? e) }
      pi.loading = false
    }
    const isClaudeModel = props.op === 'model' && dialogEngine(props.friend) === 'claude'
    const isLocalClaude = isClaudeModel && Boolean(props.selfNode) && props.friend.node === props.selfNode && typeof props.api?.modelSwitchQuery === 'function'
    const claudeWindow = reactive({ loading: isLocalClaude, st: null })
    const claudeChoices = computed(() => {
      if (!isClaudeModel) return []
      if (!isLocalClaude) return switchModelsFor('claude').map(m => ({ id: m.id, label: m.label, checked: false, disabled: false }))
      return (claudeWindow.st?.items ?? []).map(m => ({ ...m, disabled: m.disabled || m.checked }))
    })
    const claudeNote = computed(() => (!isClaudeModel ? '' : isLocalClaude ? claudeWindow.st?.reason ?? '' : MODEL_NOTE))
    async function loadClaudeWindow() {
      const found = await createModelSwitcher({ transport: props.api, log: m => console.info('[ASN]', m) }).query(props.friend.partnerId)
      if (found.state === 'none') console.info('[ASN] 查不到可切換模型的視窗', found.reason)
      Object.assign(claudeWindow, { st: found, loading: false })
    }
    async function pickClaude(choice) {
      if (!isLocalClaude) { form.model = choice.id; await submit(); return }
      emit('pick-model', { friend: props.friend, item: claudeWindow.st.items.find(m => m.id === choice.id), st: claudeWindow.st })
      close()
    }
    let closed = false
    const isSelfPull =props.op === 'handover' && dialogEngine(props.friend) === 'self_pull'
    // 接進收發室：不走後台的管理動作，直接請這台電腦核對程序與名字、寫登記
    async function submitSelfPull() {
      if (props.selfNode && props.friend.node !== props.selfNode) { st.error = '只能在那台電腦的 ASN 上接進收發室'; return }
      if (typeof props.api?.selfWindowRegister !== 'function') { st.error = '這台裝置不能接進收發室，請到那台電腦上操作'; return }
      const pid = selfPullPid(props.friend)
      const newName = String(form.newName ?? '').trim()
      if (!pid) { st.error = '看不出這是哪一個 Gemini 視窗，請關掉它重開後再接'; return }
      if (!newName) { st.error = '請給它一個名字'; return }
      st.error = ''; st.busy = true
      try {
        const r = await props.api.selfWindowRegister({ pid, name: newName, taken: props.taken.map(String) })
        st.phase = 'progress'
        st.view = { phase: 'done', done: true, text: `已接進收發室，名字是「${r?.name ?? newName}」。在那個 Gemini 視窗裡跑 asn-cli 就能寄信、收信。` }
        emit('done', { op: props.op, view: st.view })
      } catch (e) { st.error = String(e?.message ?? e) || '接不進來，請稍後再試' }
      st.busy = false
    }
    async function submit() {
      if (st.busy) return
      if (isSelfPull) { await submitSelfPull(); return }
      if (pi.groups && !pi.groups.some(g => g.options.some(o => o.value === form.model))) { st.error = PI_MODEL_PICK_ERR; return }
      if (acpView.models.length && !acpView.models.some(m => m.id === form.model)) { st.error = '請從清單選一個模型'; return }
      const err = opFormError(props.friend, props.op, form, props.item)
      if (err) { st.error = err; return }
      // 查詳情要在這裡把結果列出來；其他動作送出就收起對話框，進度由畫面上的提示列就地顯示（#1800）
      if (props.op !== 'info') { st.error = ''; closed = true; emit('run', { op: props.op, input: { newName: form.newName, model: form.model, note: form.note, ack: form.ack } }); emit('close'); return }
      st.error = ''; st.busy = true; st.phase = 'progress'
      st.view = opProgressView(null, { op: props.op })
      const v = await runPartnerOp(props.api, props.friend, props.op, form, { onUpdate: x => { if (!closed) st.view = x }, cancelled: () => closed })
      st.busy = false
      if (v?.phase === 'done') emit('done', { op: props.op, view: v, newName: form.newName })
    }
    function close() { closed = true; emit('close') }
    // 喚醒找不到對話紀錄時：關掉這個對話框，請畫面開「開新夥伴」（用原夥伴所在的電腦）
    function launchNew() { closed = true; emit('launch-new', { node: props.friend.node }) }
    onMounted(() => {
      if (isSelfPull) {
        form.newName = ''
        Promise.resolve(props.api.selfWindowDefault?.(props.taken.map(String))).then(n => { if (typeof n === 'string' && !form.newName) form.newName = n }).catch(e => console.info('[ASN] 查預設名字失敗', e?.message ?? e))
      }
      if (text.value.auto) void submit()
      if (pi.loading) void loadPiModels()
      if (acpLoader) void acpLoader.load(acpVendor)
      if (isLocalClaude) void loadClaudeWindow()
    })
    onBeforeUnmount(() => { closed = true; acpLoader?.reset() })
    return { text, form, st, submit, close, opStatusKind, T: OP_PROGRESS_TEXT, launchNew,name, pi, piNote, acpModels, acpView, reloadAcp, isSelfPull, PARTNER_NAME_MAX, showTakeoverElsewhere, isClaudeModel, claudeWindow, claudeChoices, claudeNote, pickClaude }
  },
  template: `
<asn-dialog :title="text.title" :initial-focus="isSelfPull || op === 'rename' ? '.set-input' : ''" @close="close">
  <template v-if="st.phase === 'form'">
    <p class="asn-lead" v-if="text.lead">{{ text.lead }}</p>
    <label class="op-field" v-if="isSelfPull">名字
      <input class="set-input" type="text" v-model="form.newName" :maxlength="PARTNER_NAME_MAX" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="接進收發室的名字" @keydown.enter.prevent="submit">
    </label>
    <label class="op-field" v-if="op === 'rename'">新名字
      <input class="set-input" type="text" v-model="form.newName" :maxlength="PARTNER_NAME_MAX" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="新名字" @keydown.enter.prevent="submit">
    </label>
    <label class="op-field" v-if="op === 'model' && acpView.models.length">模型
      <select class="set-sel" v-model="form.model" aria-label="模型">
        <option v-for="m in acpModels" :key="m.id" :value="m.id">{{ m.label }}</option>
      </select>
    </label>
    <label class="op-field" v-else-if="op === 'model' && pi.groups">模型
      <select class="set-sel" v-model="form.model" aria-label="模型">
        <optgroup v-for="g in pi.groups" :key="g.provider" :label="g.provider"><option v-for="o in g.options" :key="o.value" :value="o.value">{{ o.label }}</option></optgroup>
      </select>
    </label>
    <asn-status kind="busy" text="正在查這台 pi 能用的模型…" v-else-if="op === 'model' && pi.loading"></asn-status>
    <div class="op-field" v-else-if="isClaudeModel">
      <asn-status kind="busy" text="正在查這個視窗目前的模型…" v-if="claudeWindow.loading"></asn-status>
      <asn-button v-for="m in claudeChoices" :key="m.id" :data-model="m.id" :disabled="m.disabled" @click="pickClaude(m)">{{ m.checked ? '✓ ' : '' }}{{ m.label }}</asn-button>
      <asn-note role="status" v-if="claudeNote">{{ claudeNote }}</asn-note>
    </div>
    <label class="op-field" v-else-if="op === 'model'">模型
      <input class="set-input" type="text" v-model="form.model" maxlength="101" autocomplete="off" autocapitalize="off" spellcheck="false" :placeholder="text.placeholder || '例如 anthropic/claude-sonnet-5'" aria-label="模型" @keydown.enter.prevent="submit">
    </label>
    <asn-note v-if="piNote">{{ piNote }}</asn-note>
    <asn-note role="status" v-if="op === 'model' && acpView.note" aria-label="型號清單狀況" :action-label="acpView.canRetry ? acpView.retryLabel || '重新讀取' : ''" @action="reloadAcp">{{ acpView.note }}</asn-note>
    <ul class="model-points" v-if="text.points.length"><li v-for="p in text.points" :key="p">{{ p }}</li></ul>
    <label class="op-field" v-if="text.ack"><input type="checkbox" v-model="form.ack" aria-label="確認接手前要先關掉終端機"> {{ text.ack }}</label>
    <label class="op-field" v-if="op === 'handover' && !text.ack && !isSelfPull">補充的話（選填，會附在新夥伴的第一句話後面）
      <textarea class="set-area" rows="3" v-model="form.note" maxlength="1000" aria-label="補充的話"></textarea>
    </label>
    <asn-status kind="fail" :text="st.error" v-if="st.error"></asn-status>
    <asn-actions class="partner-actions">
      <asn-button @click="close">取消</asn-button>
      <asn-button :level="text.danger ? 'secondary' : 'primary'" :state="text.danger ? 'danger' : ''" v-if="!isClaudeModel" @click="submit">{{ text.ok }}</asn-button>
    </asn-actions>
  </template>
  <template v-else>
    <asn-status :kind="opStatusKind(st.view)" :text="st.view.text" v-if="st.view && st.view.text && opStatusKind(st.view)"></asn-status>
    <div role="status" v-else-if="st.view && st.view.text"><p class="asn-lead">{{ st.view.text }}</p></div>
    <ol class="op-steps" v-if="st.view && st.view.steps" aria-label="換班接手的進度">
      <li v-for="s in st.view.steps" :key="s.key" :class="'op-step-' + s.state">{{ s.text }}</li>
    </ol>
    <asn-note v-for="l in (st.view && st.view.extra) || []" :key="l">{{ l }}</asn-note>
    <dl class="op-rows" v-if="st.view && st.view.rows && st.view.rows.length"><template v-for="r in st.view.rows" :key="r.label"><dt>{{ r.label }}</dt><dd>{{ r.value }}</dd></template></dl>
    <asn-status text="沒有更多資料。" v-if="st.view && st.view.rows && !st.view.rows.length"></asn-status>
    <takeover-elsewhere v-if="st.view && showTakeoverElsewhere(st.view.result, friend, selfNode)"></takeover-elsewhere>
    <asn-actions class="partner-actions">
      <asn-button level="primary" v-if="st.view && st.view.action && st.view.action.kind === 'launch-new'" @click="launchNew">{{ T.launchNew }}</asn-button>
      <asn-button level="primary" v-if="st.view && st.view.phase === 'failed' && !st.view.noRetry" @click="submit">{{ T.retry }}</asn-button>
      <asn-button @click="close">{{ T.close }}</asn-button>
    </asn-actions>
  </template>
</asn-dialog>`,
}
