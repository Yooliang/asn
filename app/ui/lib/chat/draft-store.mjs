const byApp = new WeakMap()

export const draftKeyOf = friend => friend?.partnerId || friend?.id || ''

function makeStore() {
  const all = Vue.ref({})
  return {
    all: () => all.value,
    read: key => all.value[key] ?? '',
    write(key, text) {
      const { [key]: old, ...rest } = all.value
      all.value = text ? { ...rest, [key]: text } : rest
    },
  }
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
