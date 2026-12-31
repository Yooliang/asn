import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FID, reopenWithUnread } from '../helpers/unread-reopen-rig.mjs'
import { deskMe } from '../smoke/smoke-me.mjs'

test('#8529 打開時就停在那段對話、視窗在最前面：照舊算看過', async () => {
  const { unread, told } = await reopenWithUnread({ me: deskMe({ tabs: [FID] }), table: { window_watched: true } })
  assert.deepEqual([unread(), told()], [0, 1])
})
