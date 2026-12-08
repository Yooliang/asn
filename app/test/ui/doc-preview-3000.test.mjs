// #3000 在 ASN 裡預覽 md：純邏輯（能不能看、解碼、上限、渲染）＋掛上真的對話區（點卡片看內容、另存、看不了時說什麼、手機的儲存與分享）。
// 還原驗證：tapFile 不走預覽、openDoc 拿掉大小檢查、saveViewer 退回只看 src、renderDocument 改用聊天的 renderMarkdown，各有一支紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DOC_BROKEN, DOC_EMPTY, DOC_MAX_BYTES, DOC_TOO_BIG, dataUrlBlob, docText, previewKind } from '../../ui/lib/photo/doc-preview.mjs'
import { SHARE_FILE_NO_SUPPORT, fileCardHint, fileCardMode, previewFileItems, sharePhoto } from '../../ui/lib/photo/photo-inline.mjs'
import { renderDocument, renderMarkdown } from '../../ui/lib/chat/markdown.mjs'
import { OLD_FILE, PAST, acts, att, backend, cardSub, clickCard, file, mountPane, settle, viewer } from '../helpers/saved-loc-pane.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const md = (o = {}) => file('88888888-8888-4888-8888-888888888888', '交接說明.md', { mime: 'text/markdown', bytes: 2_000, ...o })
const urlOf = (body, mime = 'text/markdown') => `data:${mime};base64,${Buffer.from(body).toString('base64')}`
const TEXT_MD = '# 交接說明\n\n- 先看**這段** :)\n- [倉庫](https://github.com/Yooliang/asn)\n\n<script>window.__x = 1</script>\n\n![圖](https://example.com/a.png)\n'

// 假的後端：fetch 回指定的內容（或丟錯）
const shell = (body = TEXT_MD, opt = {}) => {
  const b = backend(opt)
  b.api.fetch = async id => {
    b.calls.fetch.push(id)
    if (body instanceof Error) throw body
    return { name: 'x.md', mime: 'text/markdown', data_url: urlOf(body) }
  }
  return b
}
const paper = m => viewer(m)?.querySelector('.doc-paper') ?? null
const note = m => viewer(m)?.querySelector('.pv-msg')?.textContent.trim() ?? ''
const saveBtn = m => viewer(m).querySelector('.pv-save')

test('只有 md 與 pdf 能預覽：圖片、其他檔案維持原本的行為', () => {
  assert.equal(previewKind(md()), 'md')
  assert.equal(previewKind(md({ mime: 'application/pdf' })), 'pdf')
  for (const p of [md({ mime: 'text/plain' }), md({ mime: 'toString' }), md({ kind: 'image' }), null]) assert.equal(previewKind(p), null)
  assert.equal(fileCardMode({ preview: true, desk: true, reveal: true, open: true }), 'preview')
  assert.equal(fileCardHint({ preview: true }), '點一下預覽')
  assert.equal(fileCardMode({ desk: true, reveal: true, open: true }), 'open', '不能預覽的照舊')
})

test('守門：看大圖那一層唯一的 v-html 是文件內容，而它只能是空字串或 renderDocument（淨化過）的結果', () => {
  const photoJs = jsSource('ui/lib/chat/chatpane/pane-photo.mjs')
  assert.deepEqual(photoJs.match(/\bdoc(?:: | = )\{[^}]*\}/g), ["doc: { html: '' }", 'doc = { html }'])
  assert.deepEqual(photoJs.match(/\bconst html = .+/g), ['const html = renderDocument(docText(r.data_url))'])
})

test('解碼：UTF-8 照字出來；超過上限、不是 UTF-8、不是 data URL 各有白話訊息', () => {
  assert.equal(docText(urlOf('﻿# 標題')), '# 標題')
  assert.equal(docText(urlOf('a'.repeat(DOC_MAX_BYTES))).length, DOC_MAX_BYTES)
  assert.throws(() => docText(urlOf('a'.repeat(DOC_MAX_BYTES + 1))), { message: DOC_TOO_BIG })
  assert.throws(() => docText(urlOf(Buffer.from([0xa4, 0xa4, 0xa4, 0xe5]))), { message: DOC_BROKEN })   // Big5 的「中文」
  assert.throws(() => docText('https://example.com/a.md'), { message: DOC_BROKEN })
})

test('渲染：和訊息同一套淨化（沒有腳本、不載外部圖片），但不換表情、不受聊天長度上限、超長的一段原樣顯示', () => {
  const html = renderDocument(TEXT_MD)
  assert.match(html, /<h1>交接說明<\/h1>/)
  assert.doesNotMatch(html, /<script|<img|class="emo"/)
  assert.match(html, /&lt;script&gt;/, '標籤當成字顯示')
  assert.match(renderMarkdown(':)'), /class="emo"/, '聊天訊息照舊換表情')
  assert.match(renderDocument('# 大\n\n' + '字\n\n'.repeat(40_000)), /^<h1>大<\/h1>/, '超過聊天的 6 萬字照樣有格式')
  assert.match(renderDocument('**粗** ' + 'a'.repeat(9_000)), /<strong>粗<\/strong>/)
  assert.match(renderDocument('**粗** ' + 'a'.repeat(11_000)), /^<p>\*\*粗\*\* a+<\/p>$/, '超長的一段原樣顯示')
  const t0 = performance.now()
  renderDocument('**a '.repeat(DOC_MAX_BYTES / 4))
  assert.ok(performance.now() - t0 < 1500, `上限大小的單一長段落要在一秒半內：${Math.round(performance.now() - t0)} 毫秒`)
})

test('分享檔案：用 data URL 直接轉成檔案（不走 fetch）；系統不收這種檔時講的是「這個檔案」', async t => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new TypeError('頁面的連線規則不讓讀 data URL') }
  t.after(() => { globalThis.fetch = realFetch })
  const blob = dataUrlBlob(urlOf('# 標題'))
  assert.deepEqual([blob.type, await blob.text()], ['text/markdown', '# 標題'])
  const fetchFull = async () => ({ data_url: urlOf('# 標題'), mime: 'text/markdown' })
  let got = null
  await sharePhoto({ fetchFull, id: 'i', name: 'a.md', nav: { share: async d => { got = d }, canShare: () => true } })
  assert.deepEqual([got.files[0].name, await got.files[0].text()], ['a.md', '# 標題'])
  await assert.rejects(sharePhoto({ fetchFull, id: 'i', name: 'a.md', nav: { share: async () => {}, canShare: () => false } }), { message: SHARE_FILE_NO_SUPPORT })
  assert.deepEqual(previewFileItems({ share: true }).map(i => i.key), ['save', 'share'])
  assert.deepEqual(previewFileItems({ share: false }).map(i => i.key), ['save'], '沒有分享功能的手機不放按了沒用的鈕')
  assert.deepEqual(previewFileItems({ share: false, reveal: true }).map(i => i.key), ['reveal'])
})

test('電腦：點 md 卡片是預覽（不跳另存）；看得到排好的內容、寄件人，另存照舊，Esc 關掉', async () => {
  const doc = md(), b = shell()
  const m = await mountPane(b, [doc])
  try {
    assert.equal(cardSub(m, doc).endsWith('點一下預覽'), true, cardSub(m, doc))
    assert.deepEqual(acts(m, doc), ['saveas'], '卡片下面那排和以前一樣')
    await clickCard(m, doc); await settle(m)
    assert.deepEqual([b.calls.fetch, b.calls.save], [[doc.id], []])
    assert.match(paper(m).innerHTML, /<h1>交接說明<\/h1>/)
    assert.equal(paper(m).querySelector('script, img'), null)
    assert.ok(viewer(m).querySelector('.pv-meta').textContent.includes(doc.name))
    assert.equal(viewer(m).querySelector('.pv-nav'), null, '文件沒有上一張下一張')
    assert.equal(viewer(m).querySelector('.pv-sub') !== null, true, '寄件人與時間')
    const click = new m.window.MouseEvent('click', { bubbles: true, cancelable: true })
    paper(m).querySelector('a[href]').dispatchEvent(click)
    assert.deepEqual([click.defaultPrevented, viewer(m) !== null], [true, true], '點連結不讓畫面自己跳走（交給系統瀏覽器），預覽也不關')
    await m.trigger(saveBtn(m), 'click'); await settle(m)
    assert.deepEqual(b.calls.save, [[doc.id, doc.name]])
    assert.equal(note(m).startsWith('已儲存'), true)
    assert.ok(paper(m), '存完內容還在')
    m.window.dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle(m)
    assert.equal(viewer(m), null)
  } finally { m.unmount() }
})

test('看不了的時候講白話，另存仍然能按：太大（不下載）、已損壞、下載失敗、空檔', async () => {
  const cases = [
    [md({ bytes: DOC_MAX_BYTES + 1 }), TEXT_MD, DOC_TOO_BIG, 0],
    [md(), Buffer.from([0xff, 0xfe, 0xfd]), DOC_BROKEN, 1],
    [md(), new Error('附件超過保存期限（30 天），已刪除'), '附件超過保存期限（30 天），已刪除', 1],
    [md({ bytes: 0 }), '', DOC_EMPTY, 1],
  ]
  for (const [doc, body, want, fetched] of cases) {
    const b = shell(body)
    const m = await mountPane(b, [doc])
    try {
      await clickCard(m, doc); await settle(m)
      assert.equal(note(m), want)
      assert.equal(b.calls.fetch.length, fetched, want)
      assert.equal(paper(m), null, want)
      assert.equal(saveBtn(m).disabled, false, `${want}：另存要能按`)
      await m.trigger(saveBtn(m), 'click'); await settle(m)
      assert.deepEqual(b.calls.save, [[doc.id, doc.name]], want)
    } finally { m.unmount() }
  }
})

test('過期的 md 卡片照舊變灰，點了不開預覽', async () => {
  const doc = md({ expires_at: PAST }), b = shell()
  const m = await mountPane(b, [doc, OLD_FILE])
  try {
    assert.equal(att(m, doc).querySelector('.filecard').disabled, true)
    assert.equal(cardSub(m, doc), '已過期，檔案已刪除')
    assert.equal(viewer(m), null)
  } finally { m.unmount() }
})

test('手機：點卡片是預覽，卡片下面有「儲存」可以按；有分享功能才有「分享」', async () => {
  for (const [share, want] of [[undefined, ['save']], [async () => {}, ['save', 'share']]]) {
    const doc = md(), b = shell(TEXT_MD, { phone: true })
    const m = await mountPane(b, [doc], { phone: true, globals: { navigator: { userAgent: 'node', share } } })
    try {
      assert.deepEqual(acts(m, doc), want)
      await clickCard(m, doc); await settle(m)
      assert.ok(paper(m))
      assert.deepEqual(b.calls.save, [], '點卡片不是儲存')
      await m.trigger(att(m, doc).querySelector('[data-act="save"]'), 'click'); await settle(m)
      assert.deepEqual(b.calls.save, [[doc.id, doc.name]])
    } finally { m.unmount() }
  }
})
