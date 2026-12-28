import { test } from 'node:test'
import assert from 'node:assert/strict'
import { found, hit, messageFindPage } from '../helpers/message-find-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

test('#1481 這台沒有帳本：提示字、清單都和原來一樣，打字也不去找；後來有了，點進搜尋框就能找', async () => {
  const p = await messageFindPage({ ledger: { error: 'no_ledger' } })
  const same = () => assert.deepEqual([p.box().placeholder, p.box().getAttribute('aria-label'), p.group()], ['搜尋對話...', '搜尋對話', null])
  same()
  await p.type('開會')
  same()
  assert.deepEqual(p.asked, [])
  assert.deepEqual([...p.list().querySelectorAll('.b-nick')].map(p.words), ['開會小組'])
  await p.type('沒有這個人')
  assert.equal(p.words(p.list().querySelector('.empty-list')), '找不到符合的對話。')
  p.replies.set('', found([]))
  p.replies.set('沒有這個人', found([hit('g1', 7)]))
  p.box().dispatchEvent(new p.win.Event('focus'))
  await waitFor(() => p.hits().length === 1, { what: '有帳本以後找得到' })
  assert.equal(p.box().placeholder, '搜尋聊天和訊息...')
  p.replies.set('登出了', { error: 'not_signed_in' })
  await p.type('登出了')
  await waitFor(() => p.box().placeholder === '搜尋對話...', { what: '找不了就換回原來的提示字' })
  assert.equal(p.group(), null)
})
