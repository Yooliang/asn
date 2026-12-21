import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { LINE_FLOOR } from '../../../release/version_line.mjs'

const read = rel => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const home = read('../../../site_official/public/index.html')
const appVersion = JSON.parse(read('../../package.json')).version
const tauriVersion = JSON.parse(read('../../src-tauri/tauri.conf.json')).version

const parseRoad = html => {
  const section = html.match(/<section class="road[^"]*"[^>]*id="roadmap">([\s\S]*?)<\/section>/)?.[1] ?? ''
  const lead = section.match(/<p class="roadlead">([\s\S]*?)<\/p>/)?.[1] ?? ''
  const items = [...section.matchAll(/<li class="([^"]*)"><b>([^<]*)<\/b><div><strong>([^<]*)(?:<em>([^<]*)<\/em>)?<\/strong>/g)]
    .map(m => ({ cls: m[1], version: m[2], name: m[3], tag: m[4] ?? '' }))
  return { lead, items }
}

const minorOf = v => v.split('.').slice(0, 2).join('.')
const cmp = (a, b) => a.split('.').map(Number).reduce((r, x, i) => r || x - Number(b.split('.')[i]), 0)
const current = minorOf([appVersion, LINE_FLOOR].sort(cmp).at(-1))

test('#4280 首頁藍圖卡片：解析得到 0.1 到 1.0 十張，版本由小到大', () => {
  const { items } = parseRoad(home)
  assert.deepEqual(items.map(i => i.version), ['0.1', '0.2', '0.3', '0.4', '0.5', '0.6', '0.7', '0.8', '0.9', '1.0'])
})

test('#4280 首頁藍圖卡片的進度跟著目前開發中的版本走：比現在小的已完成、現在這一張進行中、之後的都不標', () => {
  assert.equal(appVersion, tauriVersion)
  const { items } = parseRoad(home)
  for (const i of items) {
    const want = cmp(i.version, current) < 0 ? 'done' : i.version === current ? 'now' : ''
    assert.equal(i.cls, want, `${i.version} ${i.name} 的 class 應為「${want}」，App 現在是 ${appVersion}`)
    const tag = want === 'done' ? '已完成' : want === 'now' ? '進行中' : ''
    assert.equal(i.tag, tag, `${i.version} ${i.name} 的標籤應為「${tag}」`)
  }
})

test('#4280 首頁藍圖卡片：說明那一句寫的「目前在 x.y」與現在這一張一致', () => {
  const { lead } = parseRoad(home)
  assert.ok(lead.includes(`目前在 ${current}`), `說明句要寫「目前在 ${current}」：${lead}`)
})

test('#5654 藍圖頁的里程碑「目前這版」與首頁是同一張', () => {
  const page = read('../../../site_official/public/roadmap.html')
  assert.deepEqual([...page.matchAll(/<li class="now"><b>([^<]*)<\/b>/g)].map(m => m[1]), [current])
})

test('#4280 首頁藍圖卡片的名稱與版本規劃記錄的里程碑一致', () => {
  const plan = read('../../../docs/版本規劃.md')
  const { items } = parseRoad(home)
  const names = Object.fromEntries(items.map(i => [i.version, i.name]))
  assert.match(plan, /0\.4 改成完整網頁版.*多語系移到 0\.7.*0\.5 接各大模型廠商、0\.6 人與人與 AI 協作、0\.8 iPhone 版、0\.9 收費模式與金流/)
  assert.equal(names['0.3'], '地基')
  assert.equal(names['0.4'], '完整網頁版')
  assert.ok(names['0.5'].includes('模型'), names['0.5'])
  assert.equal(names['0.7'], '多語系')
  assert.equal(names['0.8'], 'iPhone 版')
  assert.equal(names['0.9'], '收費與金流')
})

test('#4280 解析本身會咬人：進度標錯、說明句沒跟上都抓得到', () => {
  const bad = home.replace(`<li class="now"><b>${current}</b>`, `<li class=""><b>${current}</b>`)
  assert.notEqual(bad, home)
  assert.equal(parseRoad(bad).items.find(i => i.version === current).cls, '')
  assert.ok(!parseRoad(home.replace(`目前在 ${current}`, '目前在 0.2')).lead.includes(`目前在 ${current}`))
})
