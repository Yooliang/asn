import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bytesBase64, sendAttachment } from '../../ui/lib/web/web-attach.mjs'
import { sendBody } from '../../ui/lib/web/web-requests.mjs'

const BASE = 'https://relay.example.test/relay'
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2, 3])
const idOf = n => `${n}f8fad5b-d9cb-469f-a165-70867728950e`

test('網頁傳附件：送出那步被說太頻繁或逾時，再按一次沿用傳好的檔，不再上傳一份', async () => {
  for (const status of [429, 408]) {
    for (const [action, to, n] of [['room_post', { room: 'g1' }, 1], ['send', { to_node: 'n1' }, 2]]) {
      const item = { kind: 'image', name: 'a.webp', data: bytesBase64(WEBP), client_id: idOf(n + (status === 408 ? 2 : 0)), ...to }
      let ups = 0
      let busy = true
      const used = []
      const backend = { call: async (a, { body }) => {
        if (a === 'attach_init') { ups += 1; return { id: idOf(ups + 4), upload_url: `${BASE}/up` } }
        if (a !== action) return {}
        used.push(body.attachment_ids[0])
        if (busy) { busy = false; throw Object.assign(new Error('操作太頻繁，請稍後再試'), { status }) }
        return { seq: 1, id: idOf(9) }
      } }
      const go = () => sendAttachment({ backend, base: BASE, fetchFn: async () => ({ ok: true }) }, item, { sendBody })
      await assert.rejects(go())
      await go()
      assert.deepEqual([ups, used[0] === used[1]], [1, true], `${action} ${status}`)
    }
  }
})
