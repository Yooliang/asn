// 文件預覽裡的 pdf 頁面（#3000）：只把頁面畫到畫布上。不啟用指令沙箱、不建連結與表單那一層，所以檔案內嵌的指令不會跑、也點不出外連。
// 頁面捲到附近才畫、捲遠了放掉畫布（手機記憶體）；點一下放大兩倍（重新畫成清楚的字，不是拉大舊圖）、再點還原。
// pdf.js 在 ui/vendor/pdfjs（build/lib/pdfjs-vendor.mjs 放的），開 pdf 才載。
import { DOC_BROKEN } from './doc-preview.mjs'

/** 有密碼的 pdf 畫面上那一句 */
export const PDF_LOCKED = '這個檔案有密碼，不能在這裡預覽。請另存後開啟。'
/** 畫頁用的元件載不進來時那一句 */
export const PDF_NO_ENGINE = '暫時開不了預覽。請另存後開啟。'
/** 某一頁畫不出來時，那一頁上的字 */
export const PDF_PAGE_FAIL = '這一頁畫不出來'
/** 手指或滑鼠移動不超過這麼多像素才算「點一下」 */
export const PDF_TAP_SLOP = 8
export const PDF_MAX_DPR = 3
export const PDF_MAX_PIXELS = 12_000_000   // 一頁畫布的像素上限（約 48 MB 記憶體）

const vendorUrl = rel => new URL(`../../vendor/pdfjs/${rel}`, import.meta.url).href

export async function loadPdfJs() {
  const lib = await import(vendorUrl('pdf.min.mjs'))
  lib.GlobalWorkerOptions.workerSrc = vendorUrl('pdf.worker.min.mjs')
  return lib
}

export const pdfOptions = data => ({
  data,
  cMapUrl: vendorUrl('cmaps/'), cMapPacked: true, standardFontDataUrl: vendorUrl('standard_fonts/'),
  wasmUrl: vendorUrl('wasm/'), iccUrl: vendorUrl('iccs/'),
  useWorkerFetch: false,   // 字型與解碼檔由畫面這一端去讀，受頁面的連線規則管
  enableXfa: false,
})

export function pdfFailText(e) {
  const errorType = e?.name
  return errorType === 'PasswordException' ? PDF_LOCKED : DOC_BROKEN
}

/** 一頁的繪製倍率：配合框寬與螢幕密度（放大後框變寬，字就跟著畫得細），總像素有上限 */
export function pageScale(page, width, dpr) {
  const s = (width / page.width) * Math.min(dpr || 1, PDF_MAX_DPR)
  const area = page.width * page.height * s * s
  return area > PDF_MAX_PIXELS ? s * Math.sqrt(PDF_MAX_PIXELS / area) : s
}

/** 按下到放開算不算「點一下」：指標幾乎沒動、外框也沒捲動（捲動、拖移都不算） */
export const isTap = (down, up) => !!down && Math.hypot(up.x - down.x, up.y - down.y) <= PDF_TAP_SLOP && up.left === down.left && up.top === down.top

function observeNear(root, els, onNear) {
  const IO = root.ownerDocument.defaultView.IntersectionObserver
  const io = new IO(list => list.forEach(e => onNear(e.target, e.isIntersecting)), { root, rootMargin: '600px 0px' })
  els.forEach(el => io.observe(el))
  return () => io.disconnect()
}

async function draw(job, el) {
  const token = el.pdfToken = (el.pdfToken || 0) + 1
  el.pdfTask?.cancel()
  const stale = () => job.dead || el.pdfToken !== token
  try {
    const page = await job.doc.getPage(Number(el.dataset.page))
    if (stale()) return
    const base = page.getViewport({ scale: 1 })
    el.style.aspectRatio = `${base.width} / ${base.height}`
    const viewport = page.getViewport({ scale: pageScale(base, el.clientWidth || base.width, el.ownerDocument.defaultView?.devicePixelRatio) })
    const canvas = el.ownerDocument.createElement('canvas')
    canvas.width = Math.floor(viewport.width)
    canvas.height = Math.floor(viewport.height)
    el.pdfTask = page.render({ canvas, viewport })
    await el.pdfTask.promise
    if (!stale()) el.replaceChildren(canvas)   // 畫好才換上，放大時舊的那張先留著、不閃白
  } catch (e) {
    if (stale()) return
    console.info('[ASN] [pdf 預覽] 第', el.dataset.page, '頁畫不出來：', String(e?.message ?? e))
    el.textContent = PDF_PAGE_FAIL
  }
}

function release(el) {
  el.pdfToken = (el.pdfToken || 0) + 1
  el.pdfTask?.cancel()
  el.pdfTask = null
  el.replaceChildren()
}

export const PdfPages = {
  name: 'PdfPages',
  props: {
    bytes: { type: Object, required: true },        // 檔案內容（Uint8Array）
    load: { type: Function, default: null },        // 取得 pdf.js；不給就載 ui/vendor 那份
    observe: { type: Function, default: null },     // 哪些頁在畫面附近；不給就用 IntersectionObserver
  },
  emits: ['ready', 'fail'],
  data: () => ({ zoomed: false }),
  template: '<div class="pdf-pages" :class="{ zoomed }" @pointerdown="down" @pointermove="move" @click.stop="tap"></div>',
  async mounted() {
    const box = this.$el
    const job = this.job = { dead: false, near: new Set(), stop: null, task: null, doc: null }
    let engine = false
    try {
      const lib = await (this.load || loadPdfJs)()
      engine = true
      if (job.dead) return
      job.task = lib.getDocument(pdfOptions(this.bytes))
      job.doc = await job.task.promise
      const first = (await job.doc.getPage(1)).getViewport({ scale: 1 })
      if (job.dead) return
      const slots = Array.from({ length: job.doc.numPages }, (_, i) => {
        const el = box.ownerDocument.createElement('div')
        el.className = 'pdf-page'
        el.dataset.page = String(i + 1)
        el.style.aspectRatio = `${first.width} / ${first.height}`
        return box.appendChild(el)
      })
      job.stop = (this.observe || observeNear)(box.parentElement, slots, (el, near) => {
        if (near === job.near.has(el)) return
        if (near) { job.near.add(el); void draw(job, el) } else { job.near.delete(el); release(el) }
      })
      this.$emit('ready', job.doc.numPages)
    } catch (e) {
      if (job.dead) return
      console.info('[ASN] [pdf 預覽] 開不了：', String(e?.name ?? ''), String(e?.message ?? e))
      this.$emit('fail', engine ? pdfFailText(e) : PDF_NO_ENGINE)
    }
  },
  beforeUnmount() {
    const job = this.job
    job.dead = true
    job.stop?.()
    job.near.forEach(release)
    void job.task?.destroy()
  },
  methods: {
    at(e) {
      const s = this.$el.parentElement
      return { x: e.clientX, y: e.clientY, left: s.scrollLeft, top: s.scrollTop }
    },
    down(e) {
      this.press = this.at(e)
      // 滑鼠抓住這一層：拖到外面放開也不會變成「點到外框」把預覽關掉
      if (e.pointerType === 'mouse' && e.button === 0) this.$el.setPointerCapture?.(e.pointerId)
    },
    move(e) {   // 放大後用滑鼠拖著看（手指本來就能上下左右捲）
      const p = this.press
      if (!p || !this.zoomed || e.pointerType !== 'mouse' || !(e.buttons & 1)) return
      const s = this.$el.parentElement
      s.scrollLeft = p.left - (e.clientX - p.x)
      s.scrollTop = p.top - (e.clientY - p.y)
    },
    async tap(e) {
      const press = this.press
      this.press = null
      if (!this.job?.doc || !isTap(press, this.at(e))) return
      const s = this.$el.parentElement
      const before = this.$el.getBoundingClientRect()
      const fx = before.width ? (e.clientX - before.left) / before.width : 0
      const fy = before.height ? (e.clientY - before.top) / before.height : 0
      this.zoomed = !this.zoomed
      await this.$nextTick()
      const after = this.$el.getBoundingClientRect()   // 讓剛剛點的那個位置留在指標底下
      s.scrollLeft += after.left + fx * after.width - e.clientX
      s.scrollTop += after.top + fy * after.height - e.clientY
      this.job.near.forEach(el => void draw(this.job, el))
    },
  },
}
