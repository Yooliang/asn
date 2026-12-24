import { t } from '../i18n/t.mjs'
import { CONTEXT_NOTICE_KEY, CONTEXT_NOTICE_KIND, NOTICE_GO, noticeRows } from './notice.mjs'
import { notifyCount } from './notice-local.mjs'

const ID_PREFIX = 'local:context:'

const usable = e => Boolean(e) && e.key === CONTEXT_NOTICE_KEY && typeof e.dkey === 'string' && typeof e.text === 'string' && e.text.trim() !== '' && Number.isFinite(e.at)

const goOf = (entry, chatState) => {
  const id = typeof entry.friendId === 'string' ? entry.friendId : ''
  if (!id || typeof chatState !== 'function' || chatState(id) === null) return null
  return { page: 'chat', label: NOTICE_GO.waiting.label, friendId: id }
}

const subLine = (entry, go) => {
  const count = notifyCount(entry.count).replace(/^[，, ]+/, ''), gone = go ? '' : t('notice_context.gone')
  return count && gone ? t('notice_context.count_and_gone', { count, note: gone }) : count || gone
}

export function contextMessages(entries, { chatState = null } = {}) {
  return (Array.isArray(entries) ? entries : []).filter(usable).sort((a, b) => a.at - b.at).map(entry => {
    const go = goOf(entry, chatState)
    const sub = subLine(entry, go)
    return { k: 'them', id: `${ID_PREFIX}${entry.dkey}`, t: entry.at, kind: CONTEXT_NOTICE_KIND, text: sub ? `${entry.text}\n${sub}` : entry.text, ...(go ? { go } : {}) }
  })
}

export function contextRows(entries, { chatState = null } = {}) {
  const messages = contextMessages(entries, { chatState })
  const goById = new Map(messages.map(m => [m.id, m.go ?? null]))
  return noticeRows(messages, { unread: 0 }).map(row => {
    const go = goById.get(row.key) ?? null
    return go ? { ...row, go } : { ...row, go: null, inert: true }
  })
}

export function mergeNoticeRows(backendRows, contextList) {
  const back = Array.isArray(backendRows) ? backendRows : []
  const ctx = Array.isArray(contextList) ? contextList : []
  const out = []
  let i = 0
  let j = 0
  while (i < back.length || j < ctx.length) {
    if (j >= ctx.length || (i < back.length && !(ctx[j].t > back[i].t))) out.push(back[i++])
    else out.push(ctx[j++])
  }
  return out
}

export function noticeRowAction(rows, key) {
  const row = (Array.isArray(rows) ? rows : []).find(r => r.key === key)
  if (!row || row.kind !== CONTEXT_NOTICE_KIND) return null
  return row.go ? { kind: 'chat', friendId: row.go.friendId } : { kind: 'none' }
}
