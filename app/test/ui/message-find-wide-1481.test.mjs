import { test } from 'node:test'
import assert from 'node:assert/strict'
import { found, hit, messageFindPage, pairAt, pairHit } from '../helpers/message-find-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

test('#1481 電腦：打字列出名稱與訊息兩組，標出對到的字；點下去停在那一則', async t => {
  const p = await messageFindPage()
  const { asked, replies, hits, words, type, press, landed } = p
  await waitFor(() => p.box().placeholder === '搜尋聊天和訊息...', { what: '提示字換成搜得到訊息' })
  assert.equal(p.box().getAttribute('aria-label'), '搜尋聊天和訊息')
  assert.equal(p.group(), null, '還沒打字不出現訊息這一組')
  replies.set('句', found([hit('g1', 7, { cut_before: true, after: '早', cut_after: true }), pairHit(20, { mine: true, at_ms: pairAt(20) + 5 }), hit('g9', 1)], { more: true, unread: 2 }))

  await t.test('一組「訊息」：對話名、誰說的、時間、那一句', async () => {
    await type(' 句 ')
    assert.match(words(p.group()), /訊息 正在找訊息…/)
    await waitFor(() => hits().length === 3, { what: '三則結果' })
    assert.deepEqual(asked.filter(Boolean), ['句'])
    assert.deepEqual(hits().map(h => [words(h.querySelector('.b-nick')), words(h.querySelector('.b-psm')), h.querySelector('mark').textContent]), [
      ['開會小組', '阿明：…群組第 7 句早…', '第 7 句'], ['佩佩', '你：佩佩第 20 句', '第 20 句'], ['不在名單裡的對話', '阿明：群組第 1 句', '第 1 句'],
    ])
    assert.equal(words(hits()[0].querySelector('.b-st')), '昨天')
    assert.match(words(p.group()), /還有更多沒列出來，多打幾個字會更準。只找得到最近 90 天內的訊息。有 2 段對話這次讀不到，沒有找進去。$/)
    assert.ok(p.list().querySelector('.empty-list + .msg-hits li'), '名稱那邊的「找不到」緊接著訊息這一組，有結果時由樣式收掉')
  })
  await t.test('打不開的那段，照實說，不換頁', async () => {
    const tabs = p.doc.querySelectorAll('.ctab').length
    await press(hits()[2])
    assert.match(words(p.group()), /這段對話不在名單裡，打不開。/)
    assert.equal(p.doc.querySelectorAll('.ctab').length, tabs)
  })
  await t.test('群組：很前面的那一則也往前載，停在那裡', async () => {
    await press(hits()[0])
    await waitFor(() => landed.some(x => x.includes('群組第 7 句')), { timeout: 8000, what: '停在群組第 7 句' })
    assert.ok(!landed.some(x => x.includes('第 130 句')))
    assert.match(words(p.doc.querySelector('.msg.flash')), /群組第 7 句/)
  })
  await t.test('一對一：用信的編號找到那一則', async () => {
    landed.length = 0
    await press(hits()[1])
    await waitFor(() => landed.some(x => x.includes('佩佩第 20 句')), { timeout: 8000, what: '停在佩佩第 20 句' })
  })
  await t.test('那一則載不到了：說載不到，不靜靜停在最底下', async () => {
    landed.length = 0
    replies.set('一百', found([pairHit(900, { at_ms: 1000 })]))
    await type('一百')
    await waitFor(() => hits().length === 1, { what: '一則結果' })
    await press(hits()[0])
    await waitFor(() => /找不到原訊息，可能在更早的紀錄。/.test(p.doc.body.textContent), { timeout: 15000, what: '說找不到' })
    assert.deepEqual(landed, [])
  })
  await t.test('名稱對得到的照舊在上面，訊息在下面', async () => {
    replies.set('開會', found([hit('g1', 7)]))
    await type('開會')
    await waitFor(() => hits().length === 1, { what: '一則結果' })
    const rows = [...p.list().querySelectorAll('.b-nick')].map(words)
    assert.deepEqual(rows, ['開會小組', '開會小組'])
    assert.ok(!p.list().querySelector('.b-nick').closest('.msg-hits'))
  })
  await t.test('一則都沒有、清空', async () => {
    await type('沒有人說過')
    await waitFor(() => /沒有找到訊息。只找得到最近 90 天內的訊息。/.test(words(p.group())), { what: '說沒有找到' })
    await type('   ')
    assert.equal(p.group(), null)
  })
})
