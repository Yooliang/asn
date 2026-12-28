import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FID, reopenWithUnread } from '../helpers/unread-reopen-rig.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { deskMe } from '../smoke/smoke-me.mjs'

test('#8529 手機停在名單：App 在最前面，上次那位也不算看過；在名單關掉別的分頁也不算；點進去才標', async () => {
  const { ui, pane, narrowColumn, unread, told, focus } = await reopenWithUnread({
    me: deskMe({ tabs: [FID] }), width: 390, table: { __phoneShell: true, relay_rooms: { by: 'none', values: {}, fallback: { __fail: 'HTTP 500' } } },
    before: async ({ page, pane, sess, refreshRooms }) => {
      assert.equal(sess.ready, false)
      pane.showList = true
      page.answer({ relay_rooms: { rooms: [] } })
      await refreshRooms()
    },
  })
  assert.deepEqual([ui.active, narrowColumn(), unread(), told()], [FID, 'list', 3, 0])
  focus()
  const { applyChatTabClose, enterShownChat } = await import('../../ui/pages/list/chat-open.mjs')
  applyChatTabClose({ tabs: [FID], active: FID })
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual([pane.showList, unread(), told()], [true, 3, 0])
  await enterShownChat(FID)
  await waitFor(() => unread() === 0 && narrowColumn() === 'chat', { timeout: 2000, what: '點進對話就標已讀' })
})
