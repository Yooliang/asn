import { plainReported } from '../notice/plain-errors.mjs'

const CLAUDE = 'Claude Code'
const INSTALL_END = Object.freeze({
  ok: n => `已替這台電腦安裝並登入 ${n}`,
  failed: () => '這次沒有完成安裝並登入',
  cancelled: () => '已取消安裝並登入',
})
export const TITLE = Object.freeze({
  here: Object.freeze({ working: n => `正在這台電腦安裝並登入 ${n}`, ...INSTALL_END }),
  install: Object.freeze({ working: n => `正在依你手機的要求安裝並登入 ${n}`, ...INSTALL_END }),
  relogin: Object.freeze({
    working: n => `正在依你手機的要求重新登入 ${n}`,
    ok: n => `已替這台電腦重新登入 ${n}`,
    failed: () => '這次沒有完成重新登入',
    cancelled: () => '已取消重新登入',
  }),
  login: Object.freeze({
    working: n => `正在依你手機的要求登入 ${n}`,
    ok: n => `已替這台電腦登入 ${n}`,
    failed: () => '這次沒有完成登入',
    cancelled: () => '已取消登入',
  }),
})
export const NOTHING_TO_DO = '不用處理，已經登入了'
export const UNSURE = '登入跑完了，還不能確認有沒有成功'
export const CANCEL_LABEL = '取消'
export const CANCEL_HINT = '已要求取消。目前這一步做完就會停下來。'
export const CLOSE_LABEL = '關閉'
export const FIRST_LINE = '正在準備'

export const initialView = () => ({ job: 'here', name: CLAUDE, title: TITLE.here.working(CLAUDE), line: FIRST_LINE, notes: [], done: false, ok: null, cancelled: false, cancelRequested: false, terminal: false, already: false, keptLogin: false, unsure: false })

export function titleOf(v) {
  if (v.done && v.already) return NOTHING_TO_DO
  if (v.done && v.ok && v.unsure) return UNSURE
  const step = !v.done ? 'working' : v.cancelled ? 'cancelled' : v.ok ? 'ok' : 'failed'
  return TITLE[v.job][step](v.name)
}

const clean = s => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 200)

function withJob(view, e) {
  const v = { ...view, job: Object.hasOwn(TITLE, e.job) ? e.job : view.job, name: clean(e.name) || view.name }
  return { ...v, title: titleOf(v) }
}

export function applyEvent(view, e) {
  const v = { ...view, notes: [...view.notes] }
  if (!e || typeof e !== 'object') return v
  if (e.phase === 'reset') return withJob(initialView(), e)
  if (e.phase === 'job') return withJob(v, e)
  if (v.done) return v
  if (e.phase === 'starting') return v
  const text = clean(plainReported(e.text))
  if (e.phase === 'done') {
    v.done = true
    v.ok = e.ok === true
    v.cancelled = e.cancelled === true
    v.terminal = e.terminal === true
    v.already = e.already === true || e.healthy === true
    v.keptLogin = e.kept_login === true
    v.unsure = e.unsure === true
    v.title = titleOf(v)
    v.line = text || (v.ok ? '完成' : '沒有完成')
    const note = clean(plainReported(e.replaced))
    if (note) v.notes.push(note)
    return v
  }
  if (text) v.line = text
  return v
}

/** 按了「取消」：只是記下要求（真正停在哪一步由 Rust 端決定），畫面照實說 */
export const requestCancel = view => (view.done ? view : { ...view, cancelRequested: true })

/** 取消鈕：還沒做完而且還沒按過才能按 */
export const canCancel = view => !view.done && !view.cancelRequested

/** 畫面上要顯示的狀態行：按過取消就補一句照實的說明 */
export const statusLines = view => [view.line, ...(view.cancelRequested && !view.done ? [CANCEL_HINT] : []), ...view.notes]
