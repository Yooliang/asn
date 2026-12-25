import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLiffHost } from '../../ui/lib/liff/liff-host.mjs'
import { LINK_REFUSED, POPUP_BLOCKED } from '../../ui/lib/web/web-host.mjs'

const BASE = 'https://relay.example/functions/v1/relay'
const ID = '66666666-1111-4111-8111-111111111111'
const FILE_URL = 'https://relay.example/storage/v1/object/sign/a.pdf?token=t&download=a.pdf'
const PDF = new TextEncoder().encode('%PDF-1.4\n')

const setup = ({ inClient = true, tab = {}, info = {}, sdk = undefined } = {}) => {
  const seen = { opened: [], tabs: [], saved: [], calls: [], fetched: [] }
  const host = createLiffHost({
    base: BASE,
    login: { renew: async () => ({ ok: true }) },
    backend: { call: async (action, options) => { seen.calls.push([action, options.query]); return { url: FILE_URL, name: 'a.pdf', mime: 'application/pdf', bytes: PDF.length, ...info } } },
    fetchFn: async url => { seen.fetched.push(url); return { ok: true, status: 200, arrayBuffer: async () => PDF.buffer } },
    download: file => { seen.saved.push(file.name) },
    openTab: url => { seen.tabs.push(url); return tab },
    sdk: sdk === undefined ? { isInClient: () => inClient, openWindow: args => { seen.opened.push(args) } } : sdk,
  })
  return { host, seen }
}

test('#7350 在 LINE 裡點網址：交給手機的瀏覽器開，不在 LINE 裡另開分頁', async () => {
  const { host, seen } = setup()
  await host.invoke('open_link', { url: 'https://example.com/a' })
  assert.deepEqual(seen.opened, [{ url: 'https://example.com/a', external: true }])
  assert.deepEqual(seen.tabs, [])
})

test('#7350 不在 LINE 裡（電腦瀏覽器打開入口）：開新分頁；被瀏覽器擋下要說', async () => {
  for (const options of [{ inClient: false }, { sdk: null }]) {
    const { host, seen } = setup(options)
    await host.invoke('open_link', { url: 'https://example.com/a' })
    assert.deepEqual(seen.tabs, ['https://example.com/a'])
    assert.deepEqual(seen.opened, [])
  }
  await assert.rejects(setup({ inClient: false, tab: null }).host.invoke('open_link', { url: 'https://example.com/a' }), { message: POPUP_BLOCKED })
})

test('#7350 不是 http／https、帶帳密的網址不開', async () => {
  for (const url of ['javascript:alert(1)', 'line://x', 'https://a:b@example.com/', '', null]) {
    const { host, seen } = setup()
    await assert.rejects(host.invoke('open_link', { url }), { message: LINK_REFUSED }, String(url))
    assert.deepEqual([seen.opened, seen.tabs], [[], []], String(url))
  }
})

test('#7350 在 LINE 裡存附件：把後台給的下載網址交給手機的瀏覽器，不在頁面裡抓檔案', async () => {
  const { host, seen } = setup()
  assert.equal(await host.invoke('relay_attachment_save', { id: ID, name: 'a.pdf' }), '')
  assert.deepEqual(seen.calls, [['attach_url', { id: ID }]])
  assert.deepEqual(seen.opened, [{ url: FILE_URL, external: true }])
  assert.deepEqual([seen.fetched, seen.saved], [[], []])
})

test('#7350 在 LINE 裡存附件：網址不在 ASN 的主機、型別不認得，都不交出去', async () => {
  for (const info of [{ url: 'https://evil.example/a.pdf' }, { mime: 'text/html' }]) {
    const { host, seen } = setup({ info })
    await assert.rejects(host.invoke('relay_attachment_save', { id: ID }), /已取消/)
    assert.deepEqual(seen.opened, [])
  }
})

test('#7350 不在 LINE 裡存附件：照舊由頁面下載', async () => {
  const { host, seen } = setup({ inClient: false })
  await host.invoke('relay_attachment_save', { id: ID })
  assert.deepEqual(seen.saved, ['a.pdf'])
  assert.deepEqual(seen.opened, [])
})
