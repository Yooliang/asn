// #3000 在 ASN 裡預覽 pdf：版本與授權有釘住、連線規則只多放 App 自己的檔；真的 pdf.js 讀真的 pdf 位元組（頁數、有密碼、壞檔）；
// 掛上真的對話區（假的只有後端與畫頁引擎）：點卡片、畫頁、捲走放掉、點一下放大重畫、拖移與捲動不算點、看不了時說什麼。
// 還原驗證：tap 拿掉 isTap、放大後不重畫、捲走不放掉、有密碼改回「已損壞」，各有一支紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { DOC_BROKEN, previewKind } from '../../ui/lib/photo/doc-preview.mjs'
import { PDF_LOCKED, PDF_MAX_PIXELS, PDF_NO_ENGINE, PDF_PAGE_FAIL, isTap, pageScale, pdfFailText, pdfOptions } from '../../ui/lib/photo/pdf-pages.mjs'
import { copyPdfjs } from '../../../build/lib/pdfjs-vendor.mjs'
import { backend, cardSub, clickCard, file, mountPane, settle, viewer } from '../helpers/saved-loc-pane.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const VERSION = '6.5.438'
const INTEGRITY = 'sha512-vg8Pw1x+AFKy4AMDvhuWl5cOYV8d698UoEANoFFhc79hqXDnZQqnOXoxw3HG907WHOg1JYOvLhP756boddFxpA=='

test('pdf.js 的版本、來源雜湊、授權釘住；打包帶齊授權檔，不帶內嵌指令的沙箱', t => {
  assert.equal(JSON.parse(read('package.json')).dependencies['pdfjs-dist'], VERSION)
  const locked = JSON.parse(read('package-lock.json')).packages['node_modules/pdfjs-dist']
  assert.deepEqual([locked.version, locked.integrity, locked.license], [VERSION, INTEGRITY, 'Apache-2.0'])
  assert.match(read('../THIRD_PARTY_NOTICES.md'), new RegExp(`pdfjs-dist\` ${VERSION.replaceAll('.', '\\.')} .*\\| Apache-2\\.0 \\|`))
  assert.match(read('../release/prep.mjs'), /copyPdfjs\(pdfjs, path\.join\(vendor, 'pdfjs'\)\)/)
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-pdfjs-'))
  t.after(() => fs.rmSync(out, { recursive: true, force: true }))
  copyPdfjs(path.join(root, 'node_modules', 'pdfjs-dist'), out)
  const names = fs.readdirSync(out, { recursive: true }).map(n => String(n).replaceAll('\\', '/'))
  for (const need of ['pdf.min.mjs', 'pdf.worker.min.mjs', 'LICENSE', 'cmaps/LICENSE', 'cmaps/UniCNS-UCS2-H.bcmap', 'standard_fonts/LICENSE_LIBERATION', 'wasm/openjpeg.wasm', 'wasm/LICENSE_OPENJPEG']) {
    assert.ok(names.includes(need), `少了 ${need}`)
  }
  assert.deepEqual(names.filter(n => /sandbox|quickjs/i.test(n)), [])
})

test('連線規則只多放 App 自己的檔；腳本規則沒有放寬；畫頁引擎讀的字型與解碼檔都在 App 裡', () => {
  const csp = JSON.parse(read('src-tauri/tauri.conf.json')).app.security.csp
  const rule = name => new RegExp(`(?:^|; )${name} ([^;]*)`).exec(csp)?.[1]
  assert.equal(rule('connect-src'), "ipc: http://ipc.localhost 'self'")
  assert.equal(rule('script-src'), "'self' 'unsafe-eval'")
  const o = pdfOptions(new Uint8Array(1))
  const vendor = pathToFileURL(path.join(root, 'ui/vendor/pdfjs/')).href
  for (const k of ['cMapUrl', 'standardFontDataUrl', 'wasmUrl', 'iccUrl']) assert.ok(o[k].startsWith(vendor), `${k}：${o[k]}`)
  assert.deepEqual([o.useWorkerFetch, o.enableXfa], [false, false])
})

// ---- 真的 pdf.js 讀真的 pdf 位元組 ----
const makePdf = (objects, trailer = '') => {
  let body = '%PDF-1.7\n'
  const at = objects.map((o, i) => { const off = body.length; body += `${i + 1} 0 obj\n${o}\nendobj\n`; return off })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  return new Uint8Array(Buffer.from(`${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailer}>>\nstartxref\n${xref}\n%%EOF`, 'latin1'))
}
const TWO_PAGES = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>']
const KEY = 'ab'.repeat(32)
const LOCKED = makePdf([...TWO_PAGES, `<< /Filter /Standard /V 1 /R 2 /O <${KEY}> /U <${KEY}> /P -4 >>`], `/Encrypt 5 0 R /ID [<${KEY}> <${KEY}>] `)
const realLib = () => import(pathToFileURL(createRequire(path.join(root, 'package.json')).resolve('pdfjs-dist/legacy/build/pdf.mjs')).href)
const open = async bytes => {
  const lib = await realLib()
  const task = lib.getDocument({ data: bytes.slice(), verbosity: 0 })
  try { const doc = await task.promise; return { pages: doc.numPages, size: (await doc.getPage(1)).getViewport({ scale: 1 }) } } finally { await task.destroy() }
}

test('真的 pdf.js：兩頁的 pdf 讀得到頁數與大小；有密碼、壞檔各自對到不同的白話句', async () => {
  const ok = await open(makePdf(TWO_PAGES))
  assert.deepEqual([ok.pages, ok.size.width, ok.size.height], [2, 595, 842])
  await assert.rejects(open(LOCKED), e => pdfFailText(e) === PDF_LOCKED || assert.fail(`${e.name}：${e.message}`))
  await assert.rejects(open(new Uint8Array(Buffer.from('%PDF-1.7\n壞掉了'))), e => pdfFailText(e) === DOC_BROKEN || assert.fail(`${e.name}：${e.message}`))
})

test('繪製倍率跟著框寬與螢幕密度走（放大就畫得更細），總像素有上限；移動或捲動過就不算點一下', () => {
  const a4 = { width: 595, height: 842 }
  assert.ok(Math.abs(pageScale(a4, 380, 2) - (380 / 595) * 2) < 1e-9)
  assert.ok(Math.abs(pageScale(a4, 760, 2) - pageScale(a4, 380, 2) * 2) < 1e-9, '框寬兩倍＝解析度兩倍')
  const big = pageScale(a4, 4000, 3)
  assert.ok(a4.width * a4.height * big * big <= PDF_MAX_PIXELS + 1)
  const down = { x: 100, y: 100, left: 0, top: 50 }
  assert.equal(isTap(down, { ...down, x: 105 }), true)
  for (const up of [{ ...down, x: 130 }, { ...down, y: 80 }, { ...down, top: 90 }, { ...down, left: 12 }]) assert.equal(isTap(down, up), false)
  assert.equal(isTap(null, down), false)
})

// ---- 掛上真的對話區（畫頁引擎是假的：node 沒有畫布）----
const pdf = (o = {}) => file('99999999-9999-4999-8999-999999999999', '十二月電費單.pdf', { mime: 'application/pdf', ...o })
function engine({ pages = 3, fail = null, badPage = 0 } = {}) {
  const log = { renders: [], cancelled: 0, destroyed: 0, opened: [] }
  let watch = null
  const lib = {
    getDocument: o => {
      log.opened.push(o)
      const doc = {
        numPages: pages,
        getPage: async n => ({
          getViewport: ({ scale }) => ({ width: 595 * scale, height: 842 * scale }),
          render: ({ viewport }) => {
            log.renders.push([n, Math.round(viewport.width)])
            const promise = n === badPage ? Promise.reject(new Error('bad page')) : Promise.resolve()
            return { promise, cancel: () => { log.cancelled++ } }
          },
        }),
      }
      return { promise: fail ? Promise.reject(fail) : Promise.resolve(doc), destroy: async () => { log.destroyed++ } }
    },
  }
  const b = backend()
  b.api.fetch = async id => { b.calls.fetch.push(id); return { mime: 'application/pdf', data_url: `data:application/pdf;base64,${Buffer.from('%PDF-1.7 x').toString('base64')}` } }
  b.api.loadPdf = async () => lib
  b.api.observePdf = (scroller, els, onNear) => { watch = { scroller, els, onNear }; return () => { watch = null } }
  return { b, log, near: (i, on = true) => watch.onNear(watch.els[i], on), watching: () => watch }
}
const box = m => viewer(m)?.querySelector('.pdf-pages') ?? null
const note = m => viewer(m)?.querySelector('.pv-msg')?.textContent.trim() ?? ''
const canvases = m => [...box(m).querySelectorAll('.pdf-page')].map(p => p.querySelectorAll('canvas').length)
const press = async (m, from, to = from) => {
  const ev = (type, at) => { const e = new m.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: at[0], clientY: at[1], button: 0 }); box(m).dispatchEvent(e) }
  ev('pointerdown', from); ev('click', to); await settle(m)
}

test('點 pdf 卡片是預覽：一頁一格、捲到附近才畫、捲遠了放掉、關掉時收乾淨', async () => {
  const doc = pdf(), e = engine()
  assert.equal(previewKind(doc), 'pdf')
  const m = await mountPane(e.b, [doc])
  try {
    assert.ok(cardSub(m, doc).endsWith('點一下預覽'))
    await clickCard(m, doc); await settle(m)
    assert.deepEqual(e.b.calls.save, [])
    assert.equal(Buffer.from(e.log.opened[0].data).toString(), '%PDF-1.7 x', '交給引擎的是下載回來的位元組')
    assert.deepEqual([canvases(m), e.log.renders, note(m)], [[0, 0, 0], [], ''])
    assert.ok(e.watching().scroller.classList.contains('pv-body'))
    e.near(0); e.near(1); await settle(m)
    assert.deepEqual(canvases(m), [1, 1, 0])
    e.near(0, false); await settle(m)
    assert.deepEqual(canvases(m), [0, 1, 0], '捲遠的那頁放掉')
    await m.trigger(viewer(m).querySelector('.pv-close'), 'click'); await settle(m)
    assert.deepEqual([viewer(m), e.log.destroyed, e.watching()], [null, 1, null])
  } finally { m.unmount() }
})

test('點一下放大、畫面上那幾頁重畫成兩倍寬的字；再點還原；拖移過就不算點', async () => {
  const doc = pdf(), e = engine()
  const m = await mountPane(e.b, [doc])
  try {
    await clickCard(m, doc); await settle(m)
    e.near(0); await settle(m)
    const page = box(m).querySelector('.pdf-page')
    let width = 300
    Object.defineProperty(page, 'clientWidth', { configurable: true, get: () => width * (box(m).classList.contains('zoomed') ? 2 : 1) })
    await press(m, [50, 60], [90, 60])
    assert.equal(box(m).classList.contains('zoomed'), false, '拖移不算點')
    e.log.renders.length = 0
    await press(m, [50, 60])
    assert.equal(box(m).classList.contains('zoomed'), true)
    assert.deepEqual(e.log.renders, [[1, 600]], '重畫的是兩倍寬，不是把舊圖拉大')
    assert.ok(viewer(m), '點頁面不會關掉預覽')
    await press(m, [50, 60], [50, 100])
    assert.equal(box(m).classList.contains('zoomed'), true)
    await press(m, [50, 60])
    assert.equal(box(m).classList.contains('zoomed'), false)
    assert.deepEqual(e.log.renders.at(-1), [1, 300])
  } finally { m.unmount() }
})

test('看不了的時候講白話、另存仍可按：有密碼、壞檔、引擎載不進來；單一頁畫壞只壞那一頁', async () => {
  const cases = [
    [engine({ fail: Object.assign(new Error('No password given'), { name: 'PasswordException' }) }), PDF_LOCKED],
    [engine({ fail: Object.assign(new Error('Invalid PDF structure'), { name: 'InvalidPDFException' }) }), DOC_BROKEN],
    [engine(), PDF_NO_ENGINE],
  ]
  cases[2][0].b.api.loadPdf = async () => { throw new Error('Failed to fetch dynamically imported module') }
  for (const [e, want] of cases) {
    const doc = pdf()
    const m = await mountPane(e.b, [doc])
    try {
      await clickCard(m, doc); await settle(m)
      assert.deepEqual([note(m), box(m)], [want, null])
      await m.trigger(viewer(m).querySelector('.pv-save'), 'click'); await settle(m)
      assert.deepEqual(e.b.calls.save, [[doc.id, doc.name]], want)
    } finally { m.unmount() }
  }
  const e = engine({ badPage: 2 }), doc = pdf()
  const m = await mountPane(e.b, [doc])
  try {
    await clickCard(m, doc); await settle(m)
    e.near(0); e.near(1); await settle(m)
    const pages = [...box(m).querySelectorAll('.pdf-page')]
    assert.deepEqual([canvases(m), pages[1].textContent], [[1, 0, 0], PDF_PAGE_FAIL])
  } finally { m.unmount() }
})
