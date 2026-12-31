import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { DEFAULT_PORT } from '../../../site_webapp/serve.mjs'

const read = rel => fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8')
const portsIn = text => [...text.matchAll(/(?:serve\.mjs[ \t]+|https?:\/\/(?:127\.0\.0\.1|localhost):|process\.argv\[2\] \?\? )(\d+)/g)].map(m => Number(m[1]))
const blocked = async port => {
  try {
    await (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) })).body?.cancel()
    return false
  } catch (e) {
    return e.cause?.message === 'bad port'
  }
}

test('#7083 本機預覽網頁版與示範站：預設埠和說明裡寫的埠，瀏覽器都打得開', async () => {
  assert.deepEqual([await blocked(5060), await blocked(5061), await blocked(6000)], [true, true, true], 'fetch 照瀏覽器同一份禁用清單擋')
  for (const site of ['site_webapp', 'site_demo']) {
    const ports = [...portsIn(read(`${site}/README.md`)), ...portsIn(read(`${site}/serve.mjs`))]
    if (site === 'site_webapp') ports.push(DEFAULT_PORT)
    assert.ok(ports.length >= 2, `${site} 找不到寫了哪個埠`)
    for (const port of ports) assert.equal(await blocked(port), false, `${site}：${port} 在瀏覽器的禁用清單裡，開起來是空白頁`)
  }
  assert.deepEqual(portsIn(read('site_webapp/README.md')), [DEFAULT_PORT], '說明寫的網址就是不帶埠時開的那個')
})

test('#7083 抓得到寫在說明與程式裡的埠', () => {
  assert.deepEqual(portsIn('node site_webapp/serve.mjs 5060\nhttp://127.0.0.1:5061/\nNumber(process.argv[2] ?? 6000)'), [5060, 5061, 6000])
})
