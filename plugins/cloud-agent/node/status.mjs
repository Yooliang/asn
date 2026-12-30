import { api, cfg, Fail, nameOf, need, partnerIdAt } from './lib.mjs'

const MAX = 60
const USAGE = '用法：node status.mjs "<一句話>" [--as <名字>] | --clear [--as <名字>]（最多 60 字，用引號包起來）'
const LOOKS_SECRET = /:\/\/[^/\s:@]*:[^/\s@]*@|authorization["']?\s*[=:]|\bbearer\s+\S|(?:api[_-]?key|token|secret|password|passwd|passphrase|credential|signature)[\w-]{0,40}["']?\s*[=:]|key["']?\s*=|(?:^|[^A-Za-z0-9])(?:sk-[\w-]{12}|AIza[\w-]{20}|gh[pousr]_[\w-]{20}|github_pat_\w{20}|xox[abprs]-[A-Za-z0-9-]{10}|eyJ[\w-]{15,}\.[\w-]{8,}\.[\w-]{8})/i

function parse(argv) {
  const a = { as: cfg.names[0] }, said = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--clear') a.clear = true
    else if (argv[i] === '--as' && i + 1 < argv.length) a.as = nameOf(argv[++i].trim())
    else if (argv[i].startsWith('--')) throw new Fail(1, `不認得的參數 ${argv[i]}\n${USAGE}`)
    else said.push(argv[i])
  }
  const text = (said[0] ?? '').replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim()
  if (said.length > 1 || (a.clear ? said.length > 0 : !text)) throw new Fail(1, USAGE)
  const n = [...text].length
  if (n > MAX) throw new Fail(1, `狀態 ${n} 字，超過 ${MAX} 字，請寫短一點`)
  if (LOOKS_SECRET.test(text)) throw new Fail(1, '這句話裡有像金鑰或密碼的字，沒有送出；同群組的人都看得到，請改寫')
  return { as: a.as, text }
}

async function main(argv) {
  const { as, text } = parse(argv)
  need()
  const at = cfg.names.indexOf(as)
  if (at < 0) throw new Fail(1, `「${as}」不在自己的名字清單上（${cfg.names.join('、')}）`)
  const partner_id = partnerIdAt(at)
  if (!partner_id) throw new Fail(2, `「${as}」還沒有夥伴編號：剛加入或剛改過名單，等 recv 重啟後 recv.log 出現 partner ids ready 再回報`)
  try { await api('partner_status', { method: 'POST', body: { partner_id, text } }) } catch (e) {
    throw new Fail(4, `狀態沒有更新：${e.code === 'not_found' ? `後台找不到「${as}」，請看 recv.log 有沒有登記成功` : e.message}`)
  }
  console.log(text ? 'status updated' : 'status cleared')
}

main(process.argv.slice(2)).then(() => {}, e => { console.error(e instanceof Fail ? e.message : `錯誤：${e.message}`); process.exitCode = e instanceof Fail ? e.code : 4 })
