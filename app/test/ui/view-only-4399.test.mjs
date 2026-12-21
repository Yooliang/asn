import test from 'node:test'
import assert from 'node:assert/strict'
import { groupErrorText } from '../../ui/lib/rooms/groups.mjs'

test('#4399 只看的成員發言被後台擋：講白話說只能觀看，不當成「只有本人能做」', () => {
  for (const raw of ['room_post HTTP 403 view_only', 'relay_room_post 失敗：HTTP 403 view_only']) {
    const t = groupErrorText(raw)
    assert.equal(t, '你在這個群組只能觀看，不能發言。', raw)
    assert.doesNotMatch(t, /HTTP|_/, raw)
  }
})
