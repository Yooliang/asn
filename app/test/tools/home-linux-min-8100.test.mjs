import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = rel => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const home = read('../../../site_official/public/index.html')
const workflow = read('../../../.github/workflows/asn-release-linux.yml')

const linuxCard = html => {
  const card = html.match(/<div class="dl">\s*<h3>[\s\S]*?<\/svg>Linux<\/h3>([\s\S]*?)<\/div>\s*<\/div>/)?.[1] ?? ''
  return card.match(/<p>([\s\S]*?)<\/p>/)?.[1] ?? ''
}

const linuxJob = yml => yml.match(/\n {2}linux:\n([\s\S]*?)\n {2}\S/)?.[1] ?? ''

test('#8100 官網 Linux 那一格寫明最低版本：Ubuntu 22.04、Debian 12', () => {
  const text = linuxCard(home)
  assert.ok(text, '首頁找不到 Linux 下載那一格')
  assert.match(text, /Ubuntu 22\.04/)
  assert.match(text, /Debian 12/)
})

test('#8100 官網寫的最低版本跟發版打包機一致：Linux 版在 ubuntu-22.04 上打包，AppImage 檢查上限是 glibc 2.35', () => {
  const job = linuxJob(workflow)
  assert.match(job, /runs-on: ubuntu-22\.04/)
  assert.match(job, /check-appimage\.sh"? \S+ 2\.35/)
})
