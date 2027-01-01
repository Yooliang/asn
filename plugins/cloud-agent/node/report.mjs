import { cfg, Fail, nameOf } from './lib.mjs'
import { noteLimit, noteOk, noteQuota, noteUsage, SESSION_RE, TOKEN_KEYS } from './report-data.mjs'

const USAGE = `用法：
  node report.mjs usage [--as <名字>] [--model <型號>] [--context-used <N>] [--context-limit <N>] [--session <對話編號> --new <N> --output <N> --cache-read <N> [--sub <N>] [--compact <N>]] [--cwd <工作資料夾>] [--started <ISO 時間或 epoch 秒>]
  node report.mjs limit [--as <名字>] [--until <ISO 時間或 epoch 秒>] [--login]
  node report.mjs quota [--as <名字>] [--five-hour-used <0～100>] [--five-hour-until <時間>] [--weekly-used <0～100>] [--weekly-until <時間>]
  node report.mjs ok [--as <名字>]`

function main(argv) {
  const [what, ...rest] = argv
  const a = {}
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i]
    if (k === '--login') { a.login = true; continue }
    if (!/^--(as|model|context-used|context-limit|session|new|output|cache-read|sub|compact|until|cwd|started|five-hour-used|five-hour-until|weekly-used|weekly-until)$/.test(k) || i + 1 >= rest.length) throw new Fail(1, `不認得的參數，或少了內容：${k}\n${USAGE}`)
    a[k.slice(2)] = rest[++i]
  }
  const name = a.as === undefined ? cfg.names[0] : nameOf(a.as)
  if (!cfg.names.includes(name)) throw new Fail(1, `ASN_CLOUD_NAMES 裡沒有「${a.as}」`)
  const num = k => {
    if (a[k] === undefined) return undefined
    if (!/^\d+$/.test(a[k])) throw new Fail(1, `--${k} 要是整數`)
    return Number(a[k])
  }
  const when = k => {
    if (a[k] === undefined) return undefined
    const at = /^\d+$/.test(a[k]) ? Number(a[k]) * 1000 : Date.parse(a[k])
    if (Number.isNaN(at)) throw new Fail(1, `--${k} 看不懂，要寫 ISO 時間或 epoch 秒`)
    return at
  }
  if (what === 'usage') {
    const tokens = { new_tokens: num('new'), output_tokens: num('output'), cache_read_tokens: num('cache-read'), sub_tokens: num('sub') ?? 0 }
    if (a.session && (!SESSION_RE.test(a.session) || TOKEN_KEYS.some(k => tokens[k] === undefined))) throw new Fail(1, `--session 要是 8 到 80 個英數字，並且同時給 --new、--output、--cache-read\n${USAGE}`)
    if (!a.session && ['new', 'output', 'cache-read', 'sub', 'compact'].some(k => a[k] !== undefined)) throw new Fail(1, `用掉的量要跟對話編號一起給：少了 --session\n${USAGE}`)
    if (!Object.keys(a).some(k => k !== 'as')) throw new Fail(1, `沒有給任何要記的內容\n${USAGE}`)
    noteUsage(name, { model: a.model, contextUsed: num('context-used'), contextLimit: num('context-limit'), session: a.session, tokens, compact: num('compact'), cwd: a.cwd, startedAt: when('started') })
  } else if (what === 'limit') {
    noteLimit(name, { until: when('until'), login: !!a.login })
  } else if (what === 'quota') {
    const windows = [['five_hour', 'five-hour'], ['weekly', 'weekly']].flatMap(([window, k]) => (a[`${k}-used`] === undefined ? [] : [{ window, used: num(`${k}-used`), until: when(`${k}-until`) }]))
    if (!windows.length || windows.some(w => w.used > 100)) throw new Fail(1, `至少要給一個用掉的百分比，0 到 100\n${USAGE}`)
    noteQuota(name, windows)
  } else if (what === 'ok') noteOk(name)
  else throw new Fail(1, USAGE)
  console.log(`noted ${what} ${name}`)
}

try { main(process.argv.slice(2)) } catch (e) { console.error(e.message); process.exitCode = e.code ?? 4 }
