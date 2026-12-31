// 「通知」分頁裡「本機自己產生」的通知列（位置 G）：不經後台、不算未讀信件，原因還在就一直列在最上面，原因消失就自己不見。
// #2702：舊內建通道夥伴現在不會出現在名單上（等級 A，有按鈕：修好並重新載入／移除舊夥伴）
// #2710：有幾位夥伴所在的電腦還沒更新、暫時不在名單上（等級 C，能關掉；關掉後同一批不再出現，有新的一位才再提醒）
// 電腦與手機共用這一份；文字純繁體中文，不出現檔名與內部名詞。node 也要能載入（測試）：Vue 只在元件 setup 裡取用。
import { AsnButton, AsnConfirm } from '../core/ui-kit.mjs'
import { getLocal, setLocal } from '../settings/local-prefs.mjs'
import { LAUNCH_ACTION_TEXT } from '../launch/launch-stage.mjs'
import { hasCjk } from './plain-errors.mjs'
import { CONTEXT_NOTICE_KEY, noticeTime } from './notice.mjs'
import { MESSAGES } from './message-table.mjs'
import { plain } from '../chat/text.mjs'
import { nickWithDevice } from '../roster/twin-device.mjs'
import { resolveTyped } from '../partner-id.mjs'

export const DISMISSED_KEY = 'asnNoticeDismissedBatch'
export const KEYLESS_KIND = 'keyless'
export const UNNUMBERED_KIND = 'unnumbered'
export const LAUNCH_KIND = 'launch'
export const ASK_KIND = 'ask'
export const ASK_ACTION = '前往'

export const FILL_ACTION = '修好並重新載入'
export const FILL_BUSY = '修好中…'
export const REMOVE_ACTION = '移除舊夥伴'
export const REMOVE_BUSY = '移除中…'
export const DISMISS_ACTION = '關掉'
export const DISMISS_NOTE = '關掉後，這幾位不會再提醒；之後有別的夥伴也不在名單上，或這幾位修好後又壞了，才會再提醒。'
export const DISMISS_NOTE_ONE = '關掉後，這一位不會再提醒；之後有別的夥伴也不在名單上，或這一位修好後又壞了，才會再提醒。'
export const dismissNote = n => (n === 1 ? DISMISS_NOTE_ONE : DISMISS_NOTE)
const UNNUMBERED_NOTE = '這幾位現在不在名單上，也不能對話。可能是它們所在電腦的 ASN 版本太舊：一般電腦請更新到最新版，雲端代理請叫它換成新版。'
const UNNUMBERED_NOTE_ONE = '這一位現在不在名單上，也不能對話。可能是它所在電腦的 ASN 版本太舊：一般電腦請更新到最新版，雲端代理請叫它換成新版。'
const KEYLESS_FAIL_LINE = '上次移除沒成功，可以再按一次。'
const UNKNOWN_NODE = '另一台電腦'
const SEP = '\u0002'

const names = list => [...new Set(list)].join('、')
export const sameNameLine = (list, more = false) => `這台電腦上${more ? '還有' : '有'}${nameInSentence(names(list))}${list.length > 1 ? `這 ${list.length} 位` : ''}和現有的夥伴同名，ASN 不會替${list.length > 1 ? '它們' : '它'}補設定。請先把現有的同名夥伴改名。`
export const sameNameResult = n => `有 ${n} 位因為和現有夥伴同名，沒有補，請先改名。`
// 名字夾在中文句子中間：英文、數字結尾或開頭的名字前後留一個空格（Gemini 夥伴），中文名字不留（甲夥伴）；多個名字看頭尾
const padBefore = s => (s && !hasCjk(s[0]) ? ' ' : '')
const padAfter = s => (s && !hasCjk(s[s.length - 1]) ? ' ' : '')
export const nameInSentence = (s, { before = true, after = true } = {}) => `${before ? padBefore(s) : ''}${s}${after ? padAfter(s) : ''}`
const sortedUnique = list => [...new Set(list)].sort()

const unnumberedMembers = list => sortedUnique((Array.isArray(list) ? list : []).filter(x => x && typeof x === 'object').map(x => `${String(x.node ?? '')}\u0001${String(x.name ?? '')}`))
/** 一批沒有編號的夥伴的穩定鑰匙：所有 { node, name } 排序後接成一串；順序不同、重複出現都得到同一串。關掉時記的就是這串（＝當下的成員集合） */
export function unnumberedBatchKey(list) { return unnumberedMembers(list).join(SEP) }
const keylessBatchKey = (removable, config) => sortedUnique([...removable, ...config]).join(SEP)
/** 現在的成員裡有沒有「不在已關集合內」的：有才再提醒；名單縮水（有人拿到編號、補好了）不算新的 */
export const hasNewMember = (recorded, members) => { const old = new Set(String(recorded ?? '').split(SEP)); return members.some(m => !old.has(m)) }

/** 讀「關掉的是哪一批」；storage 沒有、讀不出來、格式不對都當沒關掉過（不丟錯） */
export function readDismissed(storage = undefined) {
  const out = { [KEYLESS_KIND]: '', [UNNUMBERED_KIND]: '' }
  try {
    const raw = getLocal(DISMISSED_KEY, storage)
    const v = raw ? JSON.parse(raw) : null
    if (v && typeof v === 'object') for (const k of Object.keys(out)) if (typeof v[k] === 'string') out[k] = v[k]
  } catch (e) { console.info('[ASN] 本機通知：關掉的記錄讀不出來，當沒關掉過', String(e?.message ?? e)) }
  return out
}
export function writeDismissed(dismissed, storage = undefined) {
  setLocal(DISMISSED_KEY, JSON.stringify({ [KEYLESS_KIND]: dismissed?.[KEYLESS_KIND] ?? '', [UNNUMBERED_KIND]: dismissed?.[UNNUMBERED_KIND] ?? '' }), storage)
}

export const NOTIFY_KIND = 'notify'
export const NOTIFY_ENDED = '已結束'
export const notifyCount = n => (n > 1 ? `，共 ${n} 次` : '')

const SAYS_WHO = new Set(['op_working', 'op_done', 'op_failed', ...MESSAGES.filter(r => r.text.includes('{peer}')).map(r => r.key)])
const withWho = (f, e) => {
  const who = plain(f?.nick)
  return who && !SAYS_WHO.has(e.key) && !e.text.includes(who) ? `${who}：${e.text}` : e.text
}

export function notifiedRows(list, now = Date.now(), friends = []) {
  const byId = new Map((Array.isArray(friends) ? friends : []).filter(f => f?.id).map(f => [f.id, f]))
  return (Array.isArray(list) ? list : []).filter(e => e && e.key !== CONTEXT_NOTICE_KEY && typeof e.text === 'string' && Number.isFinite(e.at)).sort((a, b) => b.at - a.at).map(e => [e, byId.get(e.friendId), withWho(byId.get(e.friendId), e)]).map(([e, f, text]) => ({
    key: `local:${NOTIFY_KIND}:${e.dkey}`, kind: NOTIFY_KIND, level: e.level, batch: e.dkey, title: text, lines: [], text,
    note: `${noticeTime(e.at, now)}${notifyCount(e.count)}${e.ended ? `（${NOTIFY_ENDED}）` : ''}`, dismissible: false, t: e.at, ended: e.ended === true,
    ...(f ? { friendId: f.id, actions: [{ id: 'open', label: ASK_ACTION, disabled: false }] } : { actions: [] }),
  }))
}

const launchRow = ({ id, name }) => {
  const title = `開新夥伴「${name}」還沒看到結果，可能已經開好了，請先看名單。`
  return { key: `local:${LAUNCH_KIND}`, kind: LAUNCH_KIND, level: 'A', batch: id, title, lines: [], text: title, note: '', actions: [{ id: 'roster', label: LAUNCH_ACTION_TEXT.roster, disabled: false }], dismissible: true }
}

const askRow = f => {
  const title = `${plain(nickWithDevice(f))} 等待選擇`
  return { key: `local:${ASK_KIND}:${f.id}`, kind: ASK_KIND, level: 'A', batch: f.id, title, lines: [], text: title, note: '', actions: [{ id: 'open', label: ASK_ACTION, disabled: false }], dismissible: false, friendId: f.id }
}

export function buildLocalNotices({ asks = [], launch = null, keyless = null, unnumberedList = [], nodeNames = {}, dismissed = {}, notified = [], friends = [], quiet = () => false, now = Date.now() } = {}) {
  const seenAsk = new Set()
  const askList = (Array.isArray(asks) ? asks : []).filter(f => f && f.id)
  const rows = [...askList.filter(f => (f.pending !== true || !resolveTyped(askList, f.node, f.agent)) && !quiet(f.id) && !seenAsk.has(f.id) && seenAsk.add(f.id)).map(askRow), ...(launch ? [launchRow(launch)] : [])]
  const removable = [...new Set(keyless?.removable ?? [])], config = [...new Set(keyless?.config ?? [])], sameName = [...new Set(keyless?.sameName ?? [])]
  const stuck = keyless?.stuck && Array.isArray(keyless.stuck.names) ? keyless.stuck : null
  const all = [...new Set([...removable, ...config, ...sameName, ...(stuck?.names ?? [])])]
  if (all.length) {
    const batch = keylessBatchKey(removable, [...config, ...sameName, ...(stuck?.names ?? [])])
    if (hasNewMember(dismissed?.[KEYLESS_KIND], batch.split(SEP))) {
      const lines = []
      if (config.length) lines.push(`這台電腦上，${nameInSentence(names(config), { before: false })}${config.length > 1 ? `這 ${config.length} 位的` : '的'}設定不完整，所以沒有出現在名單上。按「${FILL_ACTION}」，ASN 會替${config.length > 1 ? '它們' : '它'}補齊設定並重新載入，讓${config.length > 1 ? '它們' : '它'}回到名單。`)
      if (sameName.length) lines.push(sameNameLine(sameName, lines.length > 0))
      if (stuck?.text) lines.push(`${lines.length ? '' : '這台電腦上，'}${names(stuck.names)}：${stuck.text.replace(/。$/, '')}。`)
      if (removable.length) lines.push(`這台電腦上${lines.length ? '還有' : '有'} ${removable.length} 位舊的${nameInSentence(names(removable))}夥伴已經不能用了。按「${REMOVE_ACTION}」清掉${removable.length > 1 ? '它們' : '它'}，再另外開新夥伴。`)
      if (keyless?.failed) lines.push(KEYLESS_FAIL_LINE)
      const actions = []
      if (config.length) actions.push({ id: 'fill', label: keyless?.filling ? FILL_BUSY : FILL_ACTION, disabled: keyless?.filling === true || keyless?.removing === true })
      if (removable.length) actions.push({ id: 'remove', label: keyless?.removing ? REMOVE_BUSY : REMOVE_ACTION, disabled: keyless?.removing === true || keyless?.filling === true })
      rows.push({
        key: `local:${KEYLESS_KIND}`, kind: KEYLESS_KIND, level: 'A', batch,
        title: `這台電腦上有 ${all.length} 位背景夥伴現在不會出現在名單上`,
        lines, text: lines.join('\n'), note: dismissNote(all.length), actions, dismissible: true,
      })
    }
  }
  const un = (Array.isArray(unnumberedList) ? unnumberedList : []).filter(x => x && typeof x === 'object' && x.name)
  if (un.length) {
    const batch = unnumberedBatchKey(un)
    if (hasNewMember(dismissed?.[UNNUMBERED_KIND], unnumberedMembers(un))) {
      const byNode = new Map(), unknown = []
      const label = n => (typeof nodeNames?.[n] === 'string' && nodeNames[n].trim() ? nodeNames[n].trim() : '')
      for (const x of un) { const n = String(x.node ?? ''); if (label(n)) byNode.set(n, [...(byNode.get(n) ?? []), String(x.name)]); else unknown.push(String(x.name)) }
      const nodes = [...byNode.keys()].sort()   // 排序：同一批不管名單順序怎麼變，寫出來的樣子都一樣
      const lines = nodes.map(n => `在「${label(n)}」：${names(byNode.get(n))}`)
      if (unknown.length) lines.push(`在${UNKNOWN_NODE}：${names(unknown.sort())}`)   // 查不到電腦名的合成一行
      lines.push(unnumberedMembers(un).length === 1 ? UNNUMBERED_NOTE_ONE : UNNUMBERED_NOTE)
      rows.push({
        key: `local:${UNNUMBERED_KIND}`, kind: UNNUMBERED_KIND, level: 'C', batch,
        title: `有 ${unnumberedMembers(un).length} 位夥伴暫時不在名單上`,   // 唯一人數：同一位重複出現不重複算，與下面的單複數同一個數字
        lines, text: lines.join('\n'), note: dismissNote(unnumberedMembers(un).length), actions: [], dismissible: true,
      })
    }
  }
  return [...rows, ...notifiedRows(notified, now, friends)]
}

export function pruneDismissed(dismissed, { keyless = null, unnumberedList = null, friends = [] } = {}) {
  const out = { ...readEmpty(), ...dismissed }
  if (keyless && !(keyless.removable?.length || keyless.config?.length || keyless.sameName?.length) && !keyless.stuck) out[KEYLESS_KIND] = ''
  else if (keyless) out[KEYLESS_KIND] = filterRecord(out[KEYLESS_KIND], inList([...(keyless.removable ?? []), ...(keyless.config ?? []), ...(keyless.sameName ?? []), ...(keyless.stuck?.names ?? [])]))
  if (Array.isArray(unnumberedList)) out[UNNUMBERED_KIND] = filterRecord(out[UNNUMBERED_KIND], notFixedYet(unnumberedList, friends))
  return out
}
const filterRecord = (recorded, keep) => String(recorded ?? '').split(SEP).filter(m => m && keep(m)).join(SEP)
const joinRecord = (recorded, batch) => sortedUnique([...String(recorded ?? '').split(SEP), ...String(batch ?? '').split(SEP)].filter(Boolean)).join(SEP)
const inList = members => { const now = new Set(members); return m => now.has(m) }
const onlineNumbered = friends => unnumberedMembers((Array.isArray(friends) ? friends : []).filter(f => f?.partnerId && f.status !== 'offline').map(f => ({ node: f.node, name: f.agent })))
const notFixedYet = (list, friends) => {
  const now = inList(unnumberedMembers(list)), fixed = inList(onlineNumbered(friends))
  return m => now(m) || !fixed(m)
}
const readEmpty = () => ({ [KEYLESS_KIND]: '', [UNNUMBERED_KIND]: '' })

export function confirmOf(id, keyless) {
  if (id === 'fill') {
    const c = [...new Set(keyless?.config ?? [])]
    return { danger: false, yes: FILL_ACTION, text: `要替這 ${c.length} 位（${names(c)}）修好並重新載入嗎？ASN 會先備份目前的設定，再替它們補齊設定並重新載入，讓它們回到名單。` }
  }
  const r = [...new Set(keyless?.removable ?? [])]
  return { danger: true, yes: REMOVE_ACTION, text: `要移除 ${r.length} 位舊的夥伴（${names(r)}）嗎？它們已經不能用了，移除後要另外開新夥伴。` }
}

/** 使用者在確認框按了「確定」之後真正做的事：c＝{ id }；watch＝createKeylessWatch 的回傳；keyless＝它的 st；show(kind, text)＝結果提示。移除與補好各自的結果句都在這裡 */
export async function runLocalConfirm(c, { watch, keyless, show }) {
  if (!c) return
  if (c.id === 'remove') {
    const ran = await watch.remove()
    if (ran === false) show('fail', '還有一件事在做，請稍後再試。')   // 忙著時 remove 回 false、failed 也是 false，不能當成功
    else if (keyless.failed) show('fail', `${(keyless.removable?.length ?? 0) === 1 ? '這位舊夥伴' : '有些舊夥伴'}沒移除成功，可以再按一次「移除舊夥伴」。`)
    else show('ok', '已移除舊夥伴，要用的話請另外開新夥伴。')
    return
  }
  const r = await watch.fill()
  const skipped = [...new Set(keyless?.sameName ?? [])].length
  if (r.ok && skipped) show('fail', `${r.count > 0 ? `已補好 ${r.count} 位，${r.count === 1 ? '它' : '它們'}回到名單了。` : ''}${sameNameResult(skipped)}`)
  else show(r.ok ? 'ok' : 'fail', r.ok ? (r.count > 0 ? `已補好 ${r.count} 位，${r.count === 1 ? '它' : '它們'}回到名單了` : '已處理完，沒有需要補的') : r.text)
}

/** 「關掉」的狀態與持久化（電腦、手機各建一個）：st 是畫面讀的 reactive；dismiss(row) 記下這一批並存起來；prune(輸入) 原因消失就清記錄 */
export function createLocalNoticeStore({ reactive = x => x, storage = undefined } = {}) {
  const store = storage
  const st = reactive(readDismissed(store))
  const save = () => void writeDismissed(st, store)
  return {
    st,
    dismiss(row) { if (row && row.kind in st) { st[row.kind] = joinRecord(st[row.kind], row.batch); save() } },
    prune(inputs) {
      const next = pruneDismissed(st, inputs)
      let changed = false
      for (const k of Object.keys(next)) if (st[k] !== next[k]) { st[k] = next[k]; changed = true }
      if (changed) save()
    },
  }
}

/** 通知分頁最上面的本機通知列（電腦與手機同一個元件）。confirm＝{ key, text, yes, danger } 目前要確認的那一則，沒有就不給 */
export const AsnNoticeList = {
  name: 'AsnNoticeList',
  components: { AsnButton, AsnConfirm },
  props: {
    rows: { type: Array, default: () => [] },
    confirm: { type: Object, default: null },
  },
  emits: ['action', 'dismiss', 'yes', 'no'],
  setup() { return { DISMISS_ACTION } },
  template: `<ul class="ln-list" v-if="rows.length" aria-label="需要處理的通知">
    <li class="ln-row" v-for="r in rows" :key="r.key" :class="'ln-' + r.kind">
      <asn-confirm v-if="confirm && confirm.key === r.key" :danger="confirm.danger" :text="confirm.text" :yes="confirm.yes" @yes="$emit('yes', r)" @no="$emit('no', r)"></asn-confirm>
      <template v-else>
        <div class="ln-title">{{ r.title }}</div>
        <p class="ln-line" v-for="(l, i) in r.lines" :key="i">{{ l }}</p>
        <p class="ln-sub" v-if="r.note">{{ r.note }}</p>
        <div class="ln-acts">
          <asn-button v-for="a in r.actions" :key="a.id" level="primary" :disabled="a.disabled" @click="$emit('action', r, a.id)">{{ a.label }}</asn-button>
          <asn-button v-if="r.dismissible" level="secondary" :aria-label="DISMISS_ACTION + '：' + r.title" @click="$emit('dismiss', r)">{{ DISMISS_ACTION }}</asn-button>
        </div>
      </template>
    </li>
  </ul>`,
}
