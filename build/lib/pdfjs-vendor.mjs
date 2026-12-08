// 在 ASN 裡預覽 pdf（#3000）用的 pdf.js：只把「畫出頁面」要的檔放進 ui/vendor/pdfjs/，由 release/prep.mjs 呼叫。
// 版本與來源雜湊釘在 app/package.json、package-lock.json（app/test/ui/pdf-preview-3000.test.mjs 守著）；各資料夾的授權檔一起帶。
// 不帶 pdf 內嵌指令用的沙箱（pdf.sandbox、quickjs），也不帶沒有 WebAssembly 時的備援版。
import fs from 'node:fs'
import path from 'node:path'

export const PDFJS_FILES = { 'legacy/build/pdf.min.mjs': 'pdf.min.mjs', 'legacy/build/pdf.worker.min.mjs': 'pdf.worker.min.mjs', LICENSE: 'LICENSE' }
export const PDFJS_DIRS = ['cmaps', 'standard_fonts', 'iccs', 'wasm']   // 中日韓字對照、標準字型、色彩設定、掃描檔常用的影像解碼
const SKIP = /quickjs|_nowasm_fallback\.js$/i

export function copyPdfjs(pkgDir, outDir) {
  fs.rmSync(outDir, { recursive: true, force: true })
  fs.mkdirSync(outDir, { recursive: true })
  for (const [from, to] of Object.entries(PDFJS_FILES)) fs.copyFileSync(path.join(pkgDir, from), path.join(outDir, to))
  for (const dir of PDFJS_DIRS) {
    fs.mkdirSync(path.join(outDir, dir))
    for (const name of fs.readdirSync(path.join(pkgDir, dir))) {
      if (!SKIP.test(name)) fs.copyFileSync(path.join(pkgDir, dir, name), path.join(outDir, dir, name))
    }
  }
}
