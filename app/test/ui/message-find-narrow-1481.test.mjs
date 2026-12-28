import { test } from 'node:test'
import assert from 'node:assert/strict'
import { found, hit, messageFindPage } from '../helpers/message-find-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

test('#1481 窄畫面：同一份元件，名稱在上、訊息在下，點下去停在那一則', async () => {
  const p = await messageFindPage({ width: 390 })
  await waitFor(() => p.box().placeholder === '搜尋聊天和訊息...', { what: '提示字換成搜得到訊息' })
  p.replies.set('開會', found([hit('g1', 7)]))
  await p.type('開會')
  await waitFor(() => p.hits().length === 1, { what: '一則結果' })
  const rows = [...p.list().querySelectorAll('.b-nick')]
  assert.deepEqual(rows.map(r => [p.words(r), Boolean(r.closest('.msg-hits'))]), [['開會小組', false], ['開會小組', true]])
  await p.press(p.hits()[0])
  await waitFor(() => p.landed.some(x => x.includes('群組第 7 句')), { timeout: 8000, what: '停在群組第 7 句' })
})
