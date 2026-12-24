// 把本機 node_modules 的第三方程式（不走 CDN）放進 ui/vendor，讓 Tauri 把它們一起打包：
//   vue → 直接複製；DiceBear → 用 esbuild 打成 ESM 檔（離線產生大頭貼）：核心＋兩種風格一檔 dicebear.mjs，其餘風格各一檔。
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { root } from '../build/lib/root.mjs'
import { AVATAR_STYLES } from '../app/ui/lib/avatar/avatar-styles.mjs'
import { RELAY_URL } from '../shared/backend-config.mjs'
import { relayUrlSource } from '../build/lib/relay-url.mjs'
import { LIFF_VENDOR_FILE, VENDOR_FILES, WEBP_ENCODER_FILE } from '../build/lib/vendor-files.mjs'
const { buildSync } = createRequire(path.join(root, 'package.json'))('esbuild')
const src = path.join(root, 'node_modules', 'vue', 'dist', 'vue.global.prod.js')
if (!fs.existsSync(src)) { console.error('找不到 node_modules/vue：先執行 npm install'); process.exit(1) }
const dicebear = id => path.join(root, 'node_modules', '@dicebear', id, 'lib', 'index.js')
if (!AVATAR_STYLES.every(s => fs.existsSync(dicebear(s.id)))) { console.error('找不到 node_modules/@dicebear：先執行 npm install'); process.exit(1) }
const vendor = path.join(root, 'ui', 'vendor')
fs.mkdirSync(vendor, { recursive: true })
fs.copyFileSync(src, path.join(vendor, 'vue.global.prod.js'))
fs.writeFileSync(path.join(vendor, 'relay-url.mjs'), relayUrlSource(RELAY_URL))
const bundle = (entry, out) => buildSync({
  entryPoints: [entry],
  outfile: path.join(vendor, out),
  nodePaths: [path.join(root, 'node_modules')], // dicebear-entry.mjs 在 build/，它 import 的 @dicebear/* 也要從 app 找
  bundle: true, format: 'esm', minify: true, platform: 'browser', target: 'es2020', loader: { '.wasm': 'binary' }, external: ['module'], legalComments: 'none', logLevel: 'warning',
})
bundle(path.join(root, '../build', 'dicebear-entry.mjs'), 'dicebear.mjs')
for (const s of AVATAR_STYLES.filter(s => !s.main)) bundle(dicebear(s.id), `dicebear-${s.id}.mjs`)
if (!fs.existsSync(path.join(root, 'node_modules', '@line', 'liff', 'core'))) { console.error('找不到 node_modules/@line/liff：先執行 npm install'); process.exit(1) }
bundle(path.join(root, '../build', 'liff-entry.mjs'), LIFF_VENDOR_FILE)
if (!fs.existsSync(path.join(root, 'node_modules', '@jsquash', 'webp', 'codec', 'enc', 'webp_enc.wasm'))) { console.error('找不到 node_modules/@jsquash/webp：先執行 npm install'); process.exit(1) }
bundle(path.join(root, '../build', 'webp-encoder-entry.mjs'), WEBP_ENCODER_FILE)
const xterm = path.join(root, 'node_modules', '@xterm', 'xterm')
if (!fs.existsSync(path.join(xterm, 'lib', 'xterm.js'))) { console.error('找不到 node_modules/@xterm/xterm：先執行 npm install'); process.exit(1) }
fs.copyFileSync(path.join(xterm, 'lib', 'xterm.js'), path.join(vendor, 'xterm.js'))
fs.copyFileSync(path.join(xterm, 'css', 'xterm.css'), path.join(vendor, 'xterm.css'))
const notMade = VENDOR_FILES.filter(name => !fs.existsSync(path.join(vendor, name)))
if (notMade.length) { console.error(`prep 沒有產出這些 vendor 檔：${notMade.join('、')}；build/lib/vendor-files.mjs 的清單要跟著改`); process.exit(1) }
// 版本更新記錄不再打包：畫面從後台的 asn_site_releases 讀（#462）；CHANGELOG.md 只給發版腳本產更新說明用
