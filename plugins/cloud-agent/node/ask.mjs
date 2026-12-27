import { cfg, Fail, nameOf, need } from './lib.mjs'
import { askOwner } from './asking.mjs'

const KINDS = { '--yes': 'allow_once', '--no': 'deny', '--option': 'other' }
const USAGE = '用法：node ask.mjs --text "<要問的事>" [--yes "<同意的字>"] [--no "<拒絕的字>"] [--option "<其他選項>"]… [--as <名字>]（選項 2 到 9 個）'

async function main(argv) {
  const a = { options: [] }
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i], v = argv[i + 1]
    if (!v?.trim() || !(k in KINDS || ['--text', '--as'].includes(k))) throw new Fail(1, `不認得的參數，或少了內容：${k}\n${USAGE}`)
    if (k in KINDS) a.options.push({ label: v, kind: KINDS[k] })
    else a[k.slice(2)] = v
  }
  if (!a.text || a.options.length < 2 || a.options.length > 9) throw new Fail(1, USAGE)
  need()
  const who = a.as ? nameOf(a.as) : cfg.names[0]
  if (!cfg.names.includes(who)) throw new Fail(1, `ASN_CLOUD_NAMES 裡沒有「${a.as}」`)
  const i = await askOwner(who, { text: a.text, options: a.options }).catch(e => { throw new Fail(4, `問不到主人：${e.message}`) })
  if (i === null) throw new Fail(3, '主人沒有回答，不要當成同意')
  console.log(`picked ${i + 1} ${a.options[i].label}`)
}

main(process.argv.slice(2)).catch(e => { console.error(e.message); process.exitCode = e.code ?? 4 })
