import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FID, reopenWithUnread } from '../helpers/unread-reopen-rig.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { deskMe } from '../smoke/smoke-me.mjs'

test('#8529 開機縮在系統匣：停在上次那位也不算看過，別台不會跟著消；回到視窗才標', async () => {
  const { ui, unread, told, focus } = await reopenWithUnread({ me: deskMe({ tabs: [FID] }) })
  assert.deepEqual([ui.active, unread(), told()], [FID, 3, 0])
  focus()
  await waitFor(() => unread() === 0, { timeout: 2000, what: '回到視窗就標已讀' })
  assert.equal(told(), 1)
})
