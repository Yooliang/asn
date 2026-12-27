import { cfg, Fail } from './lib.mjs'
import { noteLimit, noteOk, noteUsage, SESSION_RE, TOKEN_KEYS } from './report-data.mjs'

const USAGE = `用法：
  node report.mjs usage [--as <名字>] [--model <型號>] [--context-used <N>] [--context-limit <N>] [--session <對話編號> --new <N> --output <N> --cache-read <N> [--sub <N>] [--compact <N>]]
  node report.mjs limit [--as <名字>] [--until <ISO 時間或 epoch 秒>] [--login]
  node report.mjs ok [--as <名字>]`

function main(argv) {
  const [what, ...rest] = argv
  const a = {}
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i]
    if (k === '--login') { a.login = true; continue }
    if (!/^--(as|model|context-used|context-limit|session|new|output|cache-read|sub|compact|until)$/.test(k) || i + 1 >= rest.length) throw new Fail(1, `不認得的參數，或少了內容：${k}\n${USAGE}`)
    a[k.slice(2)] = rest[++i]
  }
  const name = a.as ?? cfg.names[0]
  if (!cfg.names.includes(name)) throw new Fail(1, `ASN_CLOUD_NAMES 裡沒有「${name}」`)
  const num = k => {
    if (a[k] === undefined) return undefined
    if (!/^\d+$/.test(a[k])) throw new Fail(1, `--${k} 要是整數`)
    return Number(a[k])
  }
  if (what === 'usage') {
    const tokens = { new_tokens: num('new'), output_tokens: num('output'), cache_read_tokens: num('cache-read'), sub_tokens: num('sub') ?? 0 }
    if (a.session && (!SESSION_RE.test(a.session) || TOKEN_KEYS.some(k => tokens[k] === undefined))) throw new Fail(1, `--session 要是 8 到 80 個英數字，並且同時給 --new、--output、--cache-read\n${USAGE}`)
    noteUsage(name, { model: a.model, contextUsed: num('context-used'), contextLimit: num('context-limit'), session: a.session, tokens, compact: num('compact') })
  } else if (what === 'limit') {
    const until = a.until === undefined ? undefined : /^\d+$/.test(a.until) ? Number(a.until) * 1000 : Date.parse(a.until)
    if (Number.isNaN(until)) throw new Fail(1, '--until 看不懂，要寫 ISO 時間或 epoch 秒')
    noteLimit(name, { until, login: !!a.login })
  } else if (what === 'ok') noteOk(name)
  else throw new Fail(1, USAGE)
  console.log(`noted ${what} ${name}`)
}

try { main(process.argv.slice(2)) } catch (e) { console.error(e.message); process.exitCode = e.code ?? 4 }
