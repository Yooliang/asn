import { isOffline, msgOf } from '../notice/plain-errors.mjs'
import { GROUP_FAIL_TEXT, groupErrorText } from './groups.mjs'

const noAnswer = e => isOffline(msgOf(e)) || [GROUP_FAIL_TEXT, groupErrorText('internal')].includes(groupErrorText(e))

export function createRoomLeftWatch({ gone }) {
  let before = null
  const here = new Set(), unsure = new Set()
  return {
    api: base => ({
      ...base,
      async leave(room) {
        here.add(room)
        try { return await base.leave(room) } catch (e) {
          here.delete(room)
          if (noAnswer(e)) unsure.add(room)
          throw e
        }
      },
    }),
    note(r) {
      if (r?.signed === false || !Array.isArray(r?.rooms)) return
      const now = new Set(r.rooms.map(x => x?.id))
      for (const x of Array.isArray(r.left_rooms) ? r.left_rooms : []) {
        if (!before?.has(x?.id) || now.has(x.id)) continue
        const said = unsure.delete(x.id)
        gone({ id: x.id, name: String(x.name ?? '').trim(), here: here.delete(x.id) || said })
      }
      for (const id of now) unsure.delete(id)
      before = now
    },
  }
}
