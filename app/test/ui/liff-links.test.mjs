import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLiffHost, liffTabOpener } from '../../ui/lib/liff/liff-host.mjs'

const URL_OK = 'https://zh.wikipedia.org/wiki/臺灣?a=1#b'

const setup = ({ inClient }) => {
  const opened = [], tabs = []
  const sdk = { isInClient: () => inClient, openWindow: o => { opened.push(o) } }
  const host = createLiffHost({ backend: { call: () => { throw new Error('不該碰後台') } }, login: {}, openTab: liffTabOpener(sdk, url => { tabs.push(url); return {} }) })
  return { host, opened, tabs }
}

test('在 LINE 裡點訊息的網址：交給 LINE 用外部瀏覽器開，對話留著', async () => {
  const { host, opened, tabs } = setup({ inClient: true })
  await host.invoke('open_link', { url: URL_OK })
  assert.deepEqual(opened, [{ url: URL_OK, external: true }])
  assert.deepEqual(tabs, [])
})

test('用一般瀏覽器開 LINE 入口：開新分頁', async () => {
  const { host, opened, tabs } = setup({ inClient: false })
  await host.invoke('open_link', { url: URL_OK })
  assert.deepEqual(tabs, [URL_OK])
  assert.deepEqual(opened, [])
})

test('不是一般網址就不開，跟網頁版同一個判斷', async () => {
  for (const inClient of [true, false]) {
    const { host, opened, tabs } = setup({ inClient })
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'https://me:pw@a.com', '', undefined]) await assert.rejects(host.invoke('open_link', { url }), /這個網址不能開/, String(url))
    assert.deepEqual([...opened, ...tabs], [])
  }
})
