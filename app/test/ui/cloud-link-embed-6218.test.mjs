import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildAll, LINK_FILES, linkMark, sourceText } from '../../../plugins/cloud-agent/build.mjs'
import { LINK_VERSION } from '../../ui/lib/link/link-core.mjs'

const doc = fs.readFileSync(new URL('../../../site_official/public/skill/asn-cloud-agent.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const REBUILD = '改了連線層要重跑 node plugins/cloud-agent/build.mjs，把技能文件一起提交；不要直接改文件裡那一份'
const blockAfter = (text, name) => text.split(`\n\`${name}\`：\n\n\`\`\`js\n`)[1]?.split('\n```\n')[0]
const markOf = text => /內嵌連線層：(協定版本 \d+、內容指紋 [0-9a-f]{12})。/.exec(text)?.[1]

test('#6218 雲端代理文件內嵌的連線層和網頁用的是同一份：逐字相同，協定版本與內容指紋對得上', () => {
  for (const file of LINK_FILES) assert.ok(blockAfter(doc, file.split('/').at(-1)) === sourceText(file).replace(/\n$/, ''), `${file}：${REBUILD}`)
  assert.equal(markOf(doc), linkMark(), REBUILD)
  assert.ok(markOf(doc).startsWith(`協定版本 ${LINK_VERSION}、`))
  assert.ok(buildAll().md === doc, REBUILD)
})

test('#6218 連線層任一支改一個字，指紋就變；讀不到協定版本就產不出文件', () => {
  const texts = LINK_FILES.map(f => sourceText(f))
  texts.forEach((_, i) => assert.notEqual(linkMark(texts.map((t, j) => j === i ? `${t} ` : t)), linkMark(texts)))
  assert.throws(() => linkMark([texts[0].replace('export const LINK_VERSION', 'const LINK_VERSION'), texts[1]]), /讀不到 LINK_VERSION/)
})

test('#6218 內嵌的連線層只引用自己這幾支，雲端代理不用另外抓檔', () => {
  const names = LINK_FILES.map(f => `./${f.split('/').at(-1)}`)
  for (const f of LINK_FILES) for (const [, from] of sourceText(f).matchAll(/from '([^']+)'/g)) assert.ok(names.includes(from), `${f} 引用了 ${from}`)
})
