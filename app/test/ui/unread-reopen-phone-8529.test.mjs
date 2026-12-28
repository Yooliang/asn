import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FID, reopenWithUnread } from '../helpers/unread-reopen-rig.mjs'
import { deskMe } from '../smoke/smoke-me.mjs'

test('#8529 手機打開就停在那段對話：畫面還沒碰過、沒有焦點，照舊算看過', async () => {
  const { page, narrowColumn, unread, told } = await reopenWithUnread({ me: deskMe({ tabs: [FID] }), width: 390, table: { __phoneShell: true } })
  assert.deepEqual([page.doc.hasFocus(), narrowColumn(), unread(), told()], [false, 'chat', 0, 1])
})
