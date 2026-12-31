import { cfg, Fail, nameOf } from './lib.mjs'
import { noteLimit, noteOk } from './report-data.mjs'

const USAGE = `用法：
  node report.mjs limit [--as <名字>] [--until <ISO 時間或 epoch 秒>] [--login]
  node report.mjs ok [--as <名字>]`

function main(argv) {
  const [what, ...rest] = argv
  const a = {}
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i]
    if (k === '--login') { a.login = true; continue }
    if (!/^--(as|until)$/.test(k) || i + 1 >= rest.length) throw new Fail(1, `不認得的參數，或少了內容：${k}\n${USAGE}`)
    a[k.slice(2)] = rest[++i]
  }
  const name = a.as === undefined ? cfg.names[0] : nameOf(a.as)
  if (!cfg.names.includes(name)) throw new Fail(1, `ASN_CLOUD_NAMES 裡沒有「${a.as}」`)
  if (what === 'limit') {
    const until = a.until === undefined ? undefined : /^\d+$/.test(a.until) ? Number(a.until) * 1000 : Date.parse(a.until)
    if (Number.isNaN(until)) throw new Fail(1, '--until 看不懂，要寫 ISO 時間或 epoch 秒')
    noteLimit(name, { until, login: !!a.login })
  } else if (what === 'ok') noteOk(name)
  else throw new Fail(1, USAGE)
  console.log(`noted ${what} ${name}`)
}

try { main(process.argv.slice(2)) } catch (e) { console.error(e.message); process.exitCode = e.code ?? 4 }
