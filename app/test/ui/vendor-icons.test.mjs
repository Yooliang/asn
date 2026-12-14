import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { modelVendorKey, vendorIconSvg } from '../../ui/lib/roster/vendor-icons.mjs'

test('廠商圖示：gemini 與 grok 不同、皆為 SVG', () => {
  const g = vendorIconSvg('gemini')
  const k = vendorIconSvg('grok')
  assert.notEqual(g, k)
  assert.match(g, /^<svg/)
  assert.match(k, /^<svg/)
})

test('依廠商分頁：ASN 自己那一格用小機器人（logo.svg），不是「其他」的三個點', () => {
  const html = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui/pages/list/list.html'), 'utf8')
  const asn = html.indexOf(`d.vendorKey === 'asn'" src="../../img/logo.svg"`)
  const generic = html.indexOf('v-html="vendorIcon(d.vendorKey)"')
  assert.ok(asn > 0, '要有 ASN 專用的機器人分支')
  assert.ok(asn < generic, 'ASN 分支要排在一般廠商圖示之前，否則會先落到三個點')
})

test('模型對廠商：提供者／模型編號都認得，經轉接（openrouter）看模型名，對不到回 null', () => {
  const cases = {
    'anthropic/claude-sonnet-4': 'claude', 'openai/gpt-5': 'gpt', 'openai-codex/gpt-5-codex': 'gpt', 'google/gemini-2.5-pro': 'gemini',
    'google-vertex/gemini-2.5-flash': 'gemini', 'xai/grok-4': 'grok', 'deepseek/deepseek-chat': 'deepseek', 'minimax/MiniMax-M2': 'minimax',
    'openrouter/deepseek/deepseek-chat': 'deepseek', 'claude-opus-4': 'claude', 'gpt-4.1': 'gpt', 'o3-mini': 'gpt', 'gemini-2.5-pro': 'gemini', 'abab6.5': 'minimax',
  }
  for (const [m, k] of Object.entries(cases)) assert.equal(modelVendorKey(m), k, m)
  for (const m of ['', null, undefined, 'local/llama-3', 'ollama/qwen3', 'someone/other-model', 'o', 'orange']) assert.equal(modelVendorKey(m), null, String(m))
})

test('Muse 圖示（#3465）：透明底、藍色 m 本體還在，沒有白底', async () => {
  const { decodePng } = await import('../smoke/shots/ui-shots-lib.mjs')
  const svg = vendorIconSvg('muse')
  const m = svg.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)
  assert.ok(m, 'Muse 圖示是內嵌 PNG')
  const buf = Buffer.from(m[1], 'base64')
  assert.equal(buf[25], 6, 'PNG 要是 RGBA（帶透明通道），不是帶白底的色盤圖')
  const img = decodePng(buf)
  assert.deepEqual([img.width, img.height], [64, 64])
  let transparent = 0, white = 0, blue = 0
  for (let i = 0; i < img.data.length; i += 4) {
    const [r, g, b, a] = [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]]
    if (a < 8) transparent++
    else if (r > 240 && g > 240 && b > 240 && a > 200) white++
    else if (b > 150 && b > r + 80 && a > 200) blue++
  }
  assert.ok(transparent > img.width * img.height / 2, `背景要透明（透明像素 ${transparent}）`)
  assert.equal(white, 0, '不能有不透明的白底像素')
  assert.ok(blue > 300, `藍色 m 本體要在（藍像素 ${blue}）`)
})
