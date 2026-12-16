import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const repo = path.join(root, '..')
const read = p => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const spec = read(path.join(repo, 'docs', '畫面規範.md'))
const registry = read(path.join(repo, 'docs', '提示清單.md'))

const section = () => {
  const start = spec.indexOf('### 4A-6 ')
  assert.ok(start >= 0, '畫面規範要有 4A-6 四類對照表（#4173）')
  const end = spec.indexOf('\n## ', start)
  return spec.slice(start, end < 0 ? undefined : end)
}

export const sideloadSites = texts => {
  const tokens = ['REQUEST_INSTALL_PACKAGES', 'canRequestPackageInstalls', 'ACTION_MANAGE_UNKNOWN_APP_SOURCES', 'MANAGE_UNKNOWN_APP_SOURCES']
  return texts.filter(({ text }) => tokens.some(t => text.includes(t))).map(({ name }) => name)
}

test('#4173 四類對照表每一類都在，含位置、元件、返回與焦點欄', () => {
  const body = section()
  for (const head of ['| 類別 | 位置 | 元件 | 返回、Esc、點遮罩 | 焦點 |'])
    assert.ok(body.includes(head), `對照表缺欄位列：${head}`)
  for (const kind of ['問題（夥伴問使用者', '問題（ASN 自己問', '選項（在問題框裡選）', '選項（一般選單', '確認（按下會有後果', '確認（一定要看完', '輸入（名字、密碼'])
    assert.ok(body.includes(`| ${kind}`), `對照表缺這一列：${kind}`)
  for (const anchor of ['AsnAskBox', 'AsnDialog', 'bindSheetBack', 'AsnConfirm', 'AsnMoreMenu', 'AsnText', 'backdropClose'])
    assert.ok(body.includes(anchor), `對照表缺元件錨點：${anchor}`)
})

test('#4173 文件不准再指向不存在的版面區塊定義', () => {
  const docs = fs.readdirSync(path.join(repo, 'docs')).filter(n => n.endsWith('.md'))
  const bad = docs.filter(n => read(path.join(repo, 'docs', n)).includes('版面區塊定義'))
  assert.deepEqual(bad, [], `這些文件還指向不存在的文件：${bad.join('、')}；改指地基清單或唯一出口`)
})

test('#4173 未知來源安裝有呼叫點就要先登記提示清單', () => {
  const dir = path.join(root, 'src-tauri', 'gen', 'android', 'app', 'src', 'main', 'java')
  const texts = []
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.kt')) texts.push({ name: e.name, text: read(p) })
    }
  }
  walk(dir)
  const sites = sideloadSites(texts)
  for (const name of sites)
    assert.ok(registry.includes('未知來源') && registry.includes(name), `${name} 有未知來源安裝呼叫點，提示清單要登記這一列`)
  assert.deepEqual(sideloadSites([{ name: 'X.kt', text: 'canRequestPackageInstalls()' }]), ['X.kt'])
  assert.deepEqual(sideloadSites([{ name: 'Y.kt', text: 'install()' }]), [])
})
