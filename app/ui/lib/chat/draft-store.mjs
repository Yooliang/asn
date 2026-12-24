const byApp = new WeakMap()

export const draftKeyOf = friend => friend?.partnerId || friend?.id || ''

export function createDrafts() {
  const all = Vue.ref({})
  return {
    read: key => all.value[key] ?? '',
    write(key, text) {
      const { [key]: old, ...rest } = all.value
      all.value = text ? { ...rest, [key]: text } : rest
    },
  }
}

export const shareDrafts = (app, drafts) => { byApp.set(app, drafts) }

export function draftsOf(app) {
  let drafts = app && byApp.get(app)
  if (!drafts) {
    drafts = createDrafts()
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
