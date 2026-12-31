import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { composeReply, quoteLine, withoutQuote } from '../../ui/lib/chat/reply-quote.mjs'
import { emo } from '../../ui/lib/chat/text.mjs'
import { photoText, stripPhotoLines } from '../../ui/lib/photo/photo.mjs'
import { lastWords } from '../../ui/lib/mobile/mobile.mjs'
import { roomItems } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { callReply } from '../../ui/lib/call/call-reply.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'

const warm = mountComponent({ render: () => null })
const { AsnRosterRow } = await import('../../ui/parts/roster-row.mjs')
warm.unmount()

const OLD = '這是一句很久以前說的話，長到剛好把名單那一行的四十個字全部用完，一個字都不剩喔'
const NEW = '改好了，請看第三頁'
const QUOTED = composeReply({ author: '阿明', excerpt: OLD }, NEW)
const rowHtml = /<asn-roster-row v-if="x\.kind === 'room'"[\s\S]*?<\/asn-roster-row>/.exec(fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8'))[0]

async function rowText(body) {
  const room = { id: 'g1', name: '小組', members: [], mine: [], last_seq: 1, last_from_name: '測試者', last_from_kind: 'human', last_body: [...body].slice(0, 120).join(''), last_at: '2026-12-26T00:00:00Z' }
  const hub = createRoomHub({ invoke: async () => ({ rooms: [room] }), groupApi: {}, selfNode: 'P', windowName: 'w' })
  await hub.refresh()
  const m = mountComponent({
    components: { AsnRosterRow, AsnRoomAvatar: { render: () => null } },
    setup: () => ({ x: { kind: 'room', id: 'g1', room: roomItems(hub.st.rooms)[0] }, emo, skin: 'asn', view: 'chat', ui: { mode: 'multi' }, isChatPinned: () => false, openChat() {}, listTimeText: () => '' }),
    template: rowHtml,
  })
  try { return m.find('.b-psm').textContent.trim() } finally { m.unmount() }
}

for (const [what, body] of [
  ['檔案', photoText('報表.txt', QUOTED, 'file')],
  ['照片', photoText('貓.webp', QUOTED)],
  ['名字很長的照片', photoText('Screenshot_20261224-123456_Chrome瀏覽器.webp', QUOTED)],
  ['好幾個', `${photoText('貓.webp')}\n${photoText('報表.txt', QUOTED, 'file')}`],
]) {
  test(`#7381 群組裡用回覆又帶${what}：名單那一列是新內容，不是被引用的舊話`, async () => {
    assert.equal(await rowText(body), `測試者：${NEW}`)
  })
}

test('#7381 回覆只帶檔案沒打字、或引用太長後台沒給到新內容：那一列寫檔名，不寫舊話也不空白', async () => {
  assert.equal(await rowText(photoText('報表.txt', quoteLine('阿明', OLD), 'file')), '測試者：〔檔案〕報表.txt')
  assert.equal(await rowText(photoText('報表.txt', `${quoteLine('阿明', '短')}${'舊'.repeat(120)}\n${NEW}`, 'file')), '測試者：〔檔案〕報表.txt')
})

test('#7381 沒有引用的檔案訊息、第二行以後才像引用的字，那一列照舊', async () => {
  assert.equal(await rowText(photoText('報表.txt', NEW, 'file')), `測試者：〔檔案〕報表.txt ${NEW}`)
  assert.equal(await rowText('先看這個\n↩ 回覆 阿明：好'), '測試者：先看這個 ↩ 回覆 阿明：好')
  for (const s of ['早安', ' 早安\n第二行 ', '〔檔案〕報表.txt', '', '   ']) assert.equal(withoutQuote(s), s.trim() || s)
})

test('#7381 夥伴帶檔案回覆：夥伴列和通話念出的也是新內容', () => {
  const text = stripPhotoLines(photoText('報表.txt', QUOTED, 'file'), 1), photos = [{ id: 'a', name: '報表.txt', kind: 'file' }]
  assert.equal(lastWords([{ k: 'them', text, photos }]), NEW)
  assert.equal(callReply({ text, photos }, 500).say, NEW)
})
