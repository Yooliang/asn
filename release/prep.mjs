// 把本機 node_modules 的第三方程式（不走 CDN）放進 ui/vendor，讓 Tauri 把它們一起打包：
//   vue → 直接複製；DiceBear（core＋shapes）→ 用 esbuild 打成單一 ESM 檔 dicebear.mjs（離線產生大頭貼）。
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { root } from '../build/lib/root.mjs'
import { copyPdfjs } from '../build/lib/pdfjs-vendor.mjs'
// 套件都裝在 app/node_modules；這支腳本在 release/，從自己所在的資料夾往上找不到它們，所以明指從 app 找
const { buildSync } = createRequire(path.join(root, 'package.json'))('esbuild')
const src = path.join(root, 'node_modules', 'vue', 'dist', 'vue.global.prod.js')
if (!fs.existsSync(src)) { console.error('找不到 node_modules/vue：先執行 npm install'); process.exit(1) }
if (!fs.existsSync(path.join(root, 'node_modules', '@dicebear', 'shapes'))) { console.error('找不到 node_modules/@dicebear：先執行 npm install'); process.exit(1) }
const vendor = path.join(root, 'ui', 'vendor')
fs.mkdirSync(vendor, { recursive: true })
fs.copyFileSync(src, path.join(vendor, 'vue.global.prod.js'))
buildSync({
  entryPoints: [path.join(root, '../build', 'dicebear-entry.mjs')],
  outfile: path.join(vendor, 'dicebear.mjs'),
  nodePaths: [path.join(root, 'node_modules')], // dicebear-entry.mjs 在 build/，它 import 的 @dicebear/* 也要從 app 找
  bundle: true, format: 'esm', minify: true, platform: 'browser', target: 'es2020', legalComments: 'none', logLevel: 'warning',
})
// xterm.js：在畫面裡看終端（#597）。這版只有 UMD，直接複製，要看時才載入
const xterm = path.join(root, 'node_modules', '@xterm', 'xterm')
if (!fs.existsSync(path.join(xterm, 'lib', 'xterm.js'))) { console.error('找不到 node_modules/@xterm/xterm：先執行 npm install'); process.exit(1) }
fs.copyFileSync(path.join(xterm, 'lib', 'xterm.js'), path.join(vendor, 'xterm.js'))
fs.copyFileSync(path.join(xterm, 'css', 'xterm.css'), path.join(vendor, 'xterm.css'))
// pdf.js：在 ASN 裡預覽 pdf（#3000）。帶哪些檔見 build/lib/pdfjs-vendor.mjs；開 pdf 時才載入
const pdfjs = path.join(root, 'node_modules', 'pdfjs-dist')
if (!fs.existsSync(path.join(pdfjs, 'legacy', 'build', 'pdf.min.mjs'))) { console.error('找不到 node_modules/pdfjs-dist：先執行 npm install'); process.exit(1) }
copyPdfjs(pdfjs, path.join(vendor, 'pdfjs'))
// 版本更新記錄不再打包：畫面從後台的 asn_site_releases 讀（#462）；CHANGELOG.md 只給發版腳本產更新說明用
