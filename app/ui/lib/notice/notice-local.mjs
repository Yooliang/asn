// 「通知」分頁裡「本機自己產生」的通知列（位置 G）：不經後台、不算未讀信件，原因還在就一直列在最上面，原因消失就自己不見。
// #2702：舊內建通道夥伴現在不會出現在名單上（等級 A，有按鈕：修好並重新載入／移除舊夥伴）
// #2710：有幾位夥伴所在的電腦還沒更新、暫時不在名單上（等級 C，能關掉；關掉後同一批不再出現，有新的一位才再提醒）
// 電腦與手機共用這一份；文字純繁體中文，不出現檔名與內部名詞。node 也要能載入（測試）：Vue 只在元件 setup 裡取用。
import { t } from '../i18n/t.mjs'
import { currentLang } from '../i18n/lang.mjs'
import { AsnButton, AsnConfirm } from '../core/ui-kit.mjs'
import { getLocal, setLocal } from '../settings/local-prefs.mjs'
import { LAUNCH_ACTION_TEXT } from '../launch/launch-stage.mjs'
import { hasCjk } from './plain-errors.mjs'
import { CONTEXT_NOTICE_KEY, noticeTime } from './notice.mjs'
import { plain } from '../chat/text.mjs'
import { resolveTyped } from '../partner-id.mjs'

export const DISMISSED_KEY = 'asnNoticeDismissedBatch'
export const KEYLESS_KIND = 'keyless'
export const UNNUMBERED_KIND = 'unnumbered'
export const LAUNCH_KIND = 'launch'
export const ASK_KIND = 'ask'

export const dismissNote = n => (n === 1
  ? t('local_notice.dismiss_note_single')
  : t('local_notice.dismiss_note'))
const SEP = '\u0002'

const names = list => [...new Set(list)].join(t('common.list_separator'))
const sameNameWho = list => (list.length > 1 ? t('local_notice.names_counted', { names: nameInSentence(names(list)), n: list.length }) : nameInSentence(names(list)))
export const sameNameLine = (list, more = false) => (more
  ? t('local_notice.same_name_more', { names: sameNameWho(list) })
  : t('local_notice.same_name', { names: sameNameWho(list) }))
export const sameNameResult = n => t('local_notice.same_name_skipped', { n })
// 名字夾在中文句子中間：英文、數字結尾或開頭的名字前後留一個空格（Gemini 夥伴），中文名字不留（甲夥伴）；多個名字看頭尾
const padBefore = s => (s && !hasCjk(s[0]) ? ' ' : '')
const padAfter = s => (s && !hasCjk(s[s.length - 1]) ? ' ' : '')
export const nameInSentence = (s, { before = true, after = true } = {}) => currentLang() !== 'zh-Hant' ? s : `${before ? padBefore(s) : ''}${s}${after ? padAfter(s) : ''}`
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
export const notifyCount = n => (n > 1 ? t('local_notice.times', { n }) : '')

export function notifiedRows(list, now = Date.now()) {
  return (Array.isArray(list) ? list : []).filter(e => e && e.key !== CONTEXT_NOTICE_KEY && typeof e.text === 'string' && Number.isFinite(e.at)).sort((a, b) => b.at - a.at).map(e => ({
    key: `local:${NOTIFY_KIND}:${e.dkey}`, kind: NOTIFY_KIND, level: e.level, batch: e.dkey, title: e.text, lines: [], text: e.text,
    note: `${noticeTime(e.at, now)}${notifyCount(e.count)}${e.ended ? t('local_notice.ended') : ''}`, actions: [], dismissible: false, t: e.at, ended: e.ended === true,
  }))
}

const launchRow = ({ id, name }) => {
  const title = t('local_notice.launch_unknown', { name })
  return { key: `local:${LAUNCH_KIND}`, kind: LAUNCH_KIND, level: 'A', batch: id, title, lines: [], text: title, note: '', actions: [{ id: 'roster', label: LAUNCH_ACTION_TEXT.roster, disabled: false }], dismissible: true }
}

const askRow = f => {
  const title = t('local_notice.ask', { name: plain(f.nick) })
  return { key: `local:${ASK_KIND}:${f.id}`, kind: ASK_KIND, level: 'A', batch: f.id, title, lines: [], text: title, note: '', actions: [{ id: 'open', label: t('local_notice.go'), disabled: false }], dismissible: false, friendId: f.id }
}

export function buildLocalNotices({ asks = [], launch = null, keyless = null, unnumberedList = [], nodeNames = {}, dismissed = {}, notified = [], now = Date.now() } = {}) {
  const seenAsk = new Set()
  const askList = (Array.isArray(asks) ? asks : []).filter(f => f && f.id)
  const rows = [...askList.filter(f => (f.pending !== true || !resolveTyped(askList, f.node, f.agent)) && !seenAsk.has(f.id) && seenAsk.add(f.id)).map(askRow), ...(launch ? [launchRow(launch)] : [])]
  const removable = [...new Set(keyless?.removable ?? [])], config = [...new Set(keyless?.config ?? [])], sameName = [...new Set(keyless?.sameName ?? [])]
  const stuck = keyless?.stuck && Array.isArray(keyless.stuck.names) ? keyless.stuck : null
  const all = [...new Set([...removable, ...config, ...sameName, ...(stuck?.names ?? [])])]
  if (all.length) {
    const batch = keylessBatchKey(removable, [...config, ...sameName, ...(stuck?.names ?? [])])
    if (hasNewMember(dismissed?.[KEYLESS_KIND], batch.split(SEP))) {
      const lines = []
      if (config.length) lines.push(config.length > 1
        ? t('local_notice.incomplete', { names: nameInSentence(names(config), { before: false }), n: config.length, action: t('local_notice.fill') })
        : t('local_notice.incomplete_single', { names: nameInSentence(names(config), { before: false }), action: t('local_notice.fill') }))
      if (sameName.length) lines.push(sameNameLine(sameName, lines.length > 0))
      if (stuck?.text) lines.push(lines.length
        ? t('local_notice.stuck_more', { names: names(stuck.names), reason: stuck.text.replace(/[。.]$/, '') })
        : t('local_notice.stuck', { names: names(stuck.names), reason: stuck.text.replace(/[。.]$/, '') }))
      if (removable.length) lines.push(lines.length
        ? t('local_notice.old_more', { n: removable.length, names: nameInSentence(names(removable)), action: t('local_notice.remove') })
        : t('local_notice.old', { n: removable.length, names: nameInSentence(names(removable)), action: t('local_notice.remove') }))
      if (keyless?.failed) lines.push(t('local_notice.remove_failed_before'))
      const actions = []
      if (config.length) actions.push({ id: 'fill', label: keyless?.filling ? t('local_notice.filling') : t('local_notice.fill'), disabled: keyless?.filling === true || keyless?.removing === true })
      if (removable.length) actions.push({ id: 'remove', label: keyless?.removing ? t('local_notice.removing') : t('local_notice.remove'), disabled: keyless?.removing === true || keyless?.filling === true })
      rows.push({
        key: `local:${KEYLESS_KIND}`, kind: KEYLESS_KIND, level: 'A', batch,
        title: t('local_notice.hidden_title', { count: all.length }),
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
      const lines = nodes.map(n => t('local_notice.on_device', { device: label(n), names: names(byNode.get(n)) }))
      if (unknown.length) lines.push(t('local_notice.on_unknown', { names: names(unknown.sort()) }))   // 查不到電腦名的合成一行
      lines.push(unnumberedMembers(un).length === 1 ? t('local_notice.missing_note_single') : t('local_notice.missing_note'))
      rows.push({
        key: `local:${UNNUMBERED_KIND}`, kind: UNNUMBERED_KIND, level: 'C', batch,
        title: t('local_notice.missing_title', { count: unnumberedMembers(un).length }),   // 唯一人數：同一位重複出現不重複算，與下面的單複數同一個數字
        lines, text: lines.join('\n'), note: dismissNote(unnumberedMembers(un).length), actions: [], dismissible: true,
      })
    }
  }
  return [...rows, ...notifiedRows(notified, now)]
}

export function pruneDismissed(dismissed, { keyless = null, unnumberedList = null } = {}) {
  const out = { ...readEmpty(), ...dismissed }
  if (keyless && !(keyless.removable?.length || keyless.config?.length || keyless.sameName?.length) && !keyless.stuck) out[KEYLESS_KIND] = ''
  else if (keyless) out[KEYLESS_KIND] = shrinkRecord(out[KEYLESS_KIND], [...(keyless.removable ?? []), ...(keyless.config ?? []), ...(keyless.sameName ?? []), ...(keyless.stuck?.names ?? [])])
  if (Array.isArray(unnumberedList) && !unnumberedList.length) out[UNNUMBERED_KIND] = ''
  else if (Array.isArray(unnumberedList)) out[UNNUMBERED_KIND] = shrinkRecord(out[UNNUMBERED_KIND], unnumberedMembers(unnumberedList))
  return out
}
/** 名單縮水（有人補好、拿到編號）時，把記錄收成「記錄 ∩ 現有成員」：修好又壞的同一位不會被當成舊成員而不再提醒 */
const shrinkRecord = (recorded, members) => {
  if (!recorded) return ''
  const now = new Set(members)
  return String(recorded).split(SEP).filter(m => now.has(m)).join(SEP)
}
const readEmpty = () => ({ [KEYLESS_KIND]: '', [UNNUMBERED_KIND]: '' })

/** 按了動作之後的確認框內容（位置 B）：id＝fill／remove；回 { text, yes, danger }。寫明會動到哪幾位、做什麼、可不可以還原 */
export function confirmOf(id, keyless) {
  if (id === 'fill') {
    const c = [...new Set(keyless?.config ?? [])]
    return { danger: false, yes: t('local_notice.fill'), text: t('local_notice.fill_ask', { n: c.length, names: names(c) }) }
  }
  const r = [...new Set(keyless?.removable ?? [])]
  return { danger: true, yes: t('local_notice.remove'), text: t('local_notice.remove_ask', { n: r.length, names: names(r) }) }
}

/** 使用者在確認框按了「確定」之後真正做的事：c＝{ id }；watch＝createKeylessWatch 的回傳；keyless＝它的 st；show(kind, text)＝結果提示。移除與補好各自的結果句都在這裡 */
export async function runLocalConfirm(c, { watch, keyless, show }) {
  if (!c) return
  if (c.id === 'remove') {
    const ran = await watch.remove()
    if (ran === false) show('fail', t('local_notice.busy'))   // 忙著時 remove 回 false、failed 也是 false，不能當成功
    else if (keyless.failed) show('fail', (keyless.removable?.length ?? 0) === 1
      ? t('local_notice.remove_failed_single')
      : t('local_notice.remove_failed'))
    else show('ok', t('local_notice.removed'))
    return
  }
  const r = await watch.fill()
  const skipped = [...new Set(keyless?.sameName ?? [])].length
  const fixed = !(r.count > 0) ? '' : r.count === 1 ? t('local_notice.fixed_single') : t('local_notice.fixed', { n: r.count })
  if (r.ok && skipped) show('fail', fixed ? t('common.two_sentences', { first: fixed, second: sameNameResult(skipped) }) : sameNameResult(skipped))
  else show(r.ok ? 'ok' : 'fail', r.ok ? (fixed || t('local_notice.nothing_to_fix')) : r.text)
}

/** 「關掉」的狀態與持久化（電腦、手機各建一個）：st 是畫面讀的 reactive；dismiss(row) 記下這一批並存起來；prune(輸入) 原因消失就清記錄 */
export function createLocalNoticeStore({ reactive = x => x, storage = undefined } = {}) {
  const store = storage
  const st = reactive(readDismissed(store))
  const save = () => void writeDismissed(st, store)
  return {
    st,
    dismiss(row) { if (row && row.kind in st) { st[row.kind] = row.batch; save() } },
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
  setup: () => ({ t }),
  template: `<ul class="ln-list" v-if="rows.length" :aria-label="t('local_notice.list')">
    <li class="ln-row" v-for="r in rows" :key="r.key" :class="'ln-' + r.kind">
      <asn-confirm v-if="confirm && confirm.key === r.key" :danger="confirm.danger" :text="confirm.text" :yes="confirm.yes" @yes="$emit('yes', r)" @no="$emit('no', r)"></asn-confirm>
      <template v-else>
        <div class="ln-title">{{ r.title }}</div>
        <p class="ln-line" v-for="(l, i) in r.lines" :key="i">{{ l }}</p>
        <p class="ln-sub" v-if="r.note">{{ r.note }}</p>
        <div class="ln-acts">
          <asn-button v-for="a in r.actions" :key="a.id" level="primary" :disabled="a.disabled" @click="$emit('action', r, a.id)">{{ a.label }}</asn-button>
          <asn-button v-if="r.dismissible" level="secondary" :aria-label="t('local_notice.dismiss_label', { title: r.title })" @click="$emit('dismiss', r)">{{ t('local_notice.dismiss') }}</asn-button>
        </div>
      </template>
    </li>
  </ul>`,
}
