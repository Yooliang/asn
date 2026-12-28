const byApp = new WeakMap()
let keeper = null

export const setDraftKeeper = k => { keeper = k }

export const cleanDrafts = texts => Object.fromEntries(Object.entries(texts ?? {}).filter(([key, text]) => key && typeof text === 'string' && text))

export const draftKeyOf = friend => friend?.partnerId || friend?.id || ''

function makeStore() {
  const all = Vue.ref(keeper?.load() ?? {})
  keeper?.onLate?.(texts => { all.value = { ...texts, ...all.value } })
  const store = {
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
    drafts.write(wasKey, '')
  })
  return { draft, draftKey, drafts }
}
