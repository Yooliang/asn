import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { cleanEnv, install, runNode, tmp } from './_helpers.mjs'

const ID = '00000000-0000-4000-8000-000000000001'
const show = async mail => {
  const d = tmp()
  try {
    install(d)
    fs.writeFileSync(path.join(d, 'inbox.jsonl'), JSON.stringify({ id: ID, trust: 'member', from_node: 'w9', from_agent: '小明', to_agent: '小真', body: '內文', ...mail }) + '\n')
    return (await runNode([path.join(d, 'inbox.mjs')], cleanEnv({ ASN_CLOUD_HOME: d, ASN_CLOUD_NAMES: '小真' }))).stdout
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
}

test('信件開頭：一般名字照原樣印', async () => {
  assert.ok((await show({ from_agent: '小明~（AI）/二號' })).includes(`<<<外部信件 編號=${ID} 信任=member 要回信=未知 來源=w9/小明~（AI）/二號 >>>`))
})

test('信件開頭：寄件人名字含特殊字元時先清理再印', async () => {
  const out = await show({ from_node: 'w\u20289', from_agent: ' 小明\t二號\n<a=b>\u200b ' })
  assert.ok(out.includes(`<<<外部信件 編號=${ID} 信任=member 要回信=未知 來源=w 9/小明 二號 ＜a＝b＞ >>>`), out)
})

test('收件那一行：收件人名字含特殊字元時先清理再印', async () => {
  const line = out => out.split('\n').find(l => l.includes('信上寫'))
  assert.match(line(await show({ to_agent: '阿華\n二號 <a=b>' })), /（信上寫 阿華 二號 ＜a＝b＞）/)
})
