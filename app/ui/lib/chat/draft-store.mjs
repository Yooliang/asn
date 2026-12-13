const byApp = new WeakMap(), stores = new Set()

export const draftKeyOf = friend => friend?.partnerId || friend?.id || ''

function makeStore() {
  const all = Vue.ref({})
  return {
    read: key => all.value[key] ?? '',
    write(key, text) {
      const { [key]: old, ...rest } = all.value
      all.value = text ? { ...rest, [key]: text } : rest
    },
  }
}

export function dropDraft(friend) {
  const key = draftKeyOf(friend)
  for (const store of stores) store.write(key, '')
}

export function usePerChatDraft(friendOf) {
  const app = Vue.getCurrentInstance()?.appContext.app
  let drafts = app && byApp.get(app)
  if (!drafts) {
    drafts = makeStore()
    stores.add(drafts)
    if (app) byApp.set(app, drafts)
  }
  const draftKey = Vue.computed(() => draftKeyOf(friendOf()))
  const draft = Vue.computed({ get: () => drafts.read(draftKey.value), set: text => drafts.write(draftKey.value, text) })
  Vue.watch(() => [friendOf()?.id, draftKey.value], ([id, key], [wasId, wasKey]) => {
    if (id !== wasId || key === wasKey || drafts.read(key)) return
    drafts.write(key, drafts.read(wasKey))
    drafts.write(wasKey, '')
  })
  return { draft, draftKey, drafts }
}
