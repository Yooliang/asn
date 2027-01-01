import { gapsOf, loadVendors } from '../helpers/vendor-contract.mjs'

const [vendor] = process.argv.slice(2).filter(a => !a.startsWith('--'))
const data = loadVendors()
if (vendor && !data.contract.vendors.includes(vendor)) {
  console.error(`沒有這一家：${vendor}。有 ${data.contract.vendors.join('、')}`)
  process.exit(1)
}
const rows = gapsOf(data, { vendor, all: process.argv.includes('--all') })
let head = ''
for (const r of rows) {
  const h = `${r.label}（${data.contract.routes[r.route]}）`
  if (h !== head) console.log(`\n${h}`)
  head = h
  console.log(`  ${data.contract.statuses[r.status]}｜${r.id}｜${r.name}${r.why ? `：${r.why}` : ''}${r.issues.length ? `（${r.issues.map(n => `#${n}`).join('、')}）` : ''}${r.shared ? '〔這種開法共用，只做一次〕' : ''}`)
}
console.log(`\n共 ${rows.length} 項`)
