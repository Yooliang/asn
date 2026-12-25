export function createRoomLeftWatch({ gone }) {
  let before = null
  const here = new Set()
  return {
    api: base => ({
      ...base,
      async leave(room) {
        here.add(room)
        try { return await base.leave(room) } catch (e) { here.delete(room); throw e }
      },
    }),
    note(r) {
      if (r?.signed === false || !Array.isArray(r?.rooms)) return
      const now = new Set(r.rooms.map(x => x?.id))
      for (const x of Array.isArray(r.left_rooms) ? r.left_rooms : []) {
        if (!before?.has(x?.id) || now.has(x.id)) continue
        gone({ id: x.id, name: String(x.name ?? '').trim(), here: here.delete(x.id) })
      }
      before = now
    },
  }
}
