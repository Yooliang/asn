import { replyNow } from './reply-quote.mjs'

const byApp = new WeakMap()
let keeper = null

export const setDraftKeeper = k => { keeper = k }

const QUOTE_TAIL = '\nquote'
export const quoteKey = key => `${key}${QUOTE_TAIL}`
export const textKey = key => (key.endsWith(QUOTE_TAIL) ? key.slice(0, -QUOTE_TAIL.length) : key)

export const cleanDrafts = texts => Object.fromEntries(Object.entries(texts ?? {}).filter(([key, text]) => key && typeof text === 'string' && text && texts[textKey(key)]))

function quoteOf(json) {
  try {
    const q = JSON.parse(json)
    return typeof q?.author === 'string' && typeof q.excerpt === 'string' ? q : null
  } catch (e) {
    console.info('[ASN] draft quote unreadable', String(e?.message ?? e))
    return null
  }
}

export const draftKeyOf = friend => friend?.partnerId || friend?.id || ''

function makeStore() {
  const all = Vue.ref(keeper?.load() ?? {})
  keeper?.onLate?.(texts => { all.value = { ...texts, ...all.value } })
  const quotes = new Map()
  const store = {
    quote(key) {
      const json = store.read(quoteKey(key))
      if (quotes.get(key)?.json !== json) quotes.set(key, { json, target: json ? quoteOf(json) : null })
      return quotes.get(key).target
    },
    setQuote(key, target) {
      const json = target ? JSON.stringify(target) : ''
      quotes.set(key, { json, target })
      store.write(quoteKey(key), json)
    },
    read: key => all.value[key] ?? '',
    back(key, text) {
      const now = store.read(key)
      store.write(key, now.trim() ? `${text}\n${now}` : text)
    },
    write(key, text) {
      const { [key]: old, ...rest } = all.value
      all.value = text ? { ...rest, [key]: text } : rest
      keeper?.save(all.value)
    },
  }
  return store
}

export function draftsOf(app) {
  let drafts = app && byApp.get(app)
  if (!drafts) {
    drafts = makeStore()
    if (app) byApp.set(app, drafts)
  }
  return drafts
}

export function usePerChatDraft(friendOf) {
  const drafts = draftsOf(Vue.getCurrentInstance()?.appContext.app)
  const draftKey = Vue.computed(() => draftKeyOf(friendOf()))
  const draft = Vue.computed({ get: () => drafts.read(draftKey.value), set: text => drafts.write(draftKey.value, text) })
  Vue.watch(() => [friendOf()?.id, draftKey.value], ([id, key], [wasId, wasKey]) => {
    if (id !== wasId || key === wasKey || drafts.read(key)) return
    drafts.write(key, drafts.read(wasKey))
    drafts.setQuote(key, drafts.quote(wasKey))
    drafts.write(wasKey, '')
    drafts.setQuote(wasKey, null)
  })
  const replying = Vue.computed({ get: () => replyNow(drafts.quote(draftKey.value), friendOf()), set: target => drafts.setQuote(draftKey.value, target) })
  return { draft, draftKey, drafts, replying }
}
