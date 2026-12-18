import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8')
const buildDocPath = path.join(root, 'docs', '從頭建置.md')

test('#1847 README 文件表連到從頭建置文件，目標檔存在且有 Windows／Android 兩段', () => {
  assert.ok(readme.includes('[docs/從頭建置.md](docs/從頭建置.md)'), 'README 文件表缺 docs/從頭建置.md 連結')
  assert.ok(fs.existsSync(buildDocPath), 'docs/從頭建置.md 不存在')
  const buildDoc = fs.readFileSync(buildDocPath, 'utf8')
  assert.match(buildDoc, /## 電腦版（Windows）/)
  assert.match(buildDoc, /## 手機版（Android）/)
})

test('#1847 從頭建置文件的相對連結都指向存在的檔案', () => {
  const buildDoc = fs.readFileSync(buildDocPath, 'utf8')
  const links = [...buildDoc.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1])
  const relative = links.filter((link) => !/^(https?:|mailto:|#)/.test(link))
  assert.ok(relative.length > 0, '從頭建置.md 沒有相對連結，守門等於沒掃到')
  for (const link of relative) {
    const target = path.resolve(path.dirname(buildDocPath), decodeURIComponent(link.split('#')[0]))
    assert.ok(fs.existsSync(target), `從頭建置.md 連結 ${link} 指向不存在的 ${target}`)
  }
})
