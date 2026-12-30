import fs from 'node:fs'
import { waitFor } from './wait-for.mjs'
import { openPage, out } from './whole-page.mjs'

const given = JSON.parse(process.argv[2])
const asked = []
const all = []
let ahead = 0
const realNow = Date.now
Date.now = () => realNow() + ahead
const answer = (cmd, args, next) => {
  all.push(cmd)
  if (!cmd.startsWith('deepseek_')) return next(cmd, args)
  asked.push(cmd)
  const balance = { ...given.balance, read_at: new Date(Date.now()).toISOString() }
  return { supported: true, has_key: true, failure: null, balance: cmd === 'deepseek_balance_get' ? null : balance }
}
const { W } = openPage('pages/list/list.html', { source: fs.readFileSync(0, 'utf8'), wire: g => g.__smokeAround.push(answer) })
if (given.phone) globalThis.AsnAndroid = W.AsnAndroid = {}
await import('../../ui/pages/list/list.js')

const button = (root, text) => [...(root?.querySelectorAll('button') ?? [])].find(b => b.textContent.trim() === text)
const row = () => W.document.querySelector('li[data-reader="deepseek"]')
const self = () => [...W.document.querySelectorAll('.dv-list .dv-row')].find(r => !r.querySelector('[aria-label="設備順序"]'))
const reads = () => asked.filter(c => c === 'deepseek_balance_read').length
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 5)) }
const open = async () => {
  ;(await waitFor(() => button(self(), '詳情'), { timeout: 20_000, what: '這台的「詳情」' })).click()
  await waitFor(row, { timeout: 20_000, what: 'DeepSeek 那一列' })
  await settle()
  return { reads: reads(), text: row().textContent.replace(/\s+/g, ' ') }
}
const leave = async () => {
  const back = await waitFor(() => W.document.querySelector(given.back), { what: '回設備清單' })
  back.click()
  await waitFor(() => !row(), { what: '離開詳情' })
}

if (given.phone) {
  await waitFor(() => all.includes('relay_list'), { timeout: 20_000, what: '手機那一頁載好' })
  await settle()
  out(JSON.stringify({ asked }))
  process.exit(0)
}
const result = { beforeOpen: null, opens: [] }
await waitFor(() => asked.includes('deepseek_balance_get'), { timeout: 20_000, what: '開頁先問有沒有金鑰' })
await waitFor(() => button(self(), '詳情'), { timeout: 20_000, what: '設備清單' })
result.beforeOpen = reads()
for (const minutes of given.after) {
  if (result.opens.length) await leave()
  ahead += minutes * 60_000
  result.opens.push(await open())
}
out(JSON.stringify(result))
process.exit(0)
