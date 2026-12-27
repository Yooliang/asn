import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
export const DIR = 'shared/vendors'
const NEED_WHY = ['partial', 'ready', 'todo', 'cannot', 'na']
const WITHOUT_WINDOW_TOO = ['waiting', 'answer', 'slash', 'rename', 'close', 'resume', 'come-back', 'handover', 'interrupt', 'info']
const ROUTE_STATUS = ['todo', 'cannot']
const WORKS = ['done', 'partial']
const DEFINED = '(?:fn|const|static|struct|trait|enum|type|let|var|function|class|export|mod|def)'
const TEXT_FIELDS = ['id', 'group', 'name', 'takes', 'gives', 'cannot']

const json = p => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'))

export function loadVendors() {
  const contract = json(`${DIR}/contract.json`)
  const shared = {}
  for (const r of Object.keys(contract.routes)) {
    const p = `${DIR}/routes/${r}.json`
    if (fs.existsSync(path.join(ROOT, p))) shared[r] = json(p)
  }
  const files = fs.readdirSync(path.join(ROOT, DIR)).filter(f => f.endsWith('.json') && f !== 'contract.json').map(f => f.slice(0, -5))
  const vendors = Object.fromEntries(files.map(f => [f, json(`${DIR}/${f}.json`)]))
  return { contract, shared, vendors }
}

export function capsOf({ contract, shared, vendors }, vendor, route) {
  const r = vendors[vendor]?.routes?.[route]
  if (!r || r.supported === false) return null
  const base = r.own ? {} : shared[route]?.items ?? {}
  const all = { ...base, ...r.items }
  return Object.fromEntries(contract.items.map(i => [i.id, all[i.id]]))
}

function placeError(place, readText) {
  const [file, symbol] = String(place).split('#')
  const text = readText(file)
  if (text === null) return `找不到檔案 ${file}`
  if (symbol && !new RegExp(`\\b${DEFINED}\\s+(?:mut\\s+|default\\s+|async\\s+|function\\s+|const\\s+)*${symbol}\\b`).test(text)) return `${file} 裡沒有定義 ${symbol}`
  return ''
}

export const readRepoText = file => {
  const p = path.join(ROOT, file)
  if (!fs.existsSync(p)) return null
  return fs.statSync(p).isDirectory() ? '' : fs.readFileSync(p, 'utf8')
}

export function checkContract(data, readText = readRepoText) {
  const { contract, shared, vendors } = data
  const errs = []
  const ids = contract.items.map(i => i.id)
  const known = new Set(ids)
  if (known.size !== ids.length) errs.push('contract.json 有兩項用了同一個代號')
  for (const i of contract.items) {
    for (const f of TEXT_FIELDS) if (!String(i[f] ?? '').trim()) errs.push(`contract.json 的「${i.id}」沒寫 ${f}`)
    for (const f of ['claude', 'plug']) {
      if (!Array.isArray(i[f]) || !i[f].length) errs.push(`contract.json 的「${i.id}」沒寫 ${f}`)
      for (const p of i[f] ?? []) {
        const e = placeError(p, readText)
        if (e) errs.push(`contract.json 的「${i.id}」${f}：${e}`)
      }
    }
    for (const r of i.sharedOn ?? []) if (!(r in contract.routes)) errs.push(`contract.json 的「${i.id}」sharedOn 寫了不認得的開法 ${r}`)
  }
  const checkCap = (where, id, cap) => {
    if (!known.has(id)) return errs.push(`${where} 有 contract.json 沒定義的項目「${id}」`)
    if (!cap || !(cap.status in contract.statuses)) return errs.push(`${where} 的「${id}」沒寫狀態，或狀態不認得`)
    if (NEED_WHY.includes(cap.status) && !String(cap.why ?? '').trim()) errs.push(`${where} 的「${id}」是「${contract.statuses[cap.status]}」，要寫 why`)
  }
  for (const [route, base] of Object.entries(shared)) {
    const want = contract.items.filter(i => i.sharedOn.includes(route)).map(i => i.id)
    for (const id of want) if (!base.items[id]) errs.push(`routes/${route}.json 少了「${id}」`)
    for (const [id, cap] of Object.entries(base.items)) {
      checkCap(`routes/${route}.json`, id, cap)
      if (known.has(id) && !want.includes(id)) errs.push(`routes/${route}.json 的「${id}」各家不同，要寫在各家自己的檔`)
    }
  }
  const listed = Object.keys(vendors).sort()
  if (listed.join() !== [...contract.vendors].sort().join()) errs.push(`shared/vendors 的廠商檔（${listed.join('、')}）和 contract.json 的名單對不上`)
  for (const [vendorId, v] of Object.entries(vendors)) {
    if (v.id !== vendorId) errs.push(`${vendorId}.json 的 id 寫成 ${v.id}`)
    for (const route of Object.keys(contract.routes)) {
      const r = v.routes?.[route]
      const where = `${vendorId}.json 的 ${route}`
      if (!r) { errs.push(`${where} 沒寫`); continue }
      if (r.supported === false) {
        if (!String(r.why ?? '').trim()) errs.push(`${where} 不支援，要寫 why`)
        if (r.status !== undefined && !ROUTE_STATUS.includes(r.status)) errs.push(`${where} 整種開法用不到時，狀態只能寫 ${ROUTE_STATUS.join('、')}`)
        continue
      }
      for (const [id, cap] of Object.entries(r.items ?? {})) {
        checkCap(where, id, cap)
        if (!r.own && shared[route]?.items[id]) errs.push(`${where} 的「${id}」是共用的，只能改 routes/${route}.json`)
      }
      for (const [id, cap] of Object.entries(capsOf(data, vendorId, route))) if (!cap) errs.push(`${where} 少了「${id}」`)
      if (r.window === false) {
        if (r.items?.terminal?.status !== 'na') errs.push(`${where} 沒有終端畫面，「terminal」要寫 na`)
        for (const id of WITHOUT_WINDOW_TOO) if (r.items?.[id]?.status === 'na') errs.push(`${where} 的「${id}」沒有終端畫面也做得到，不能寫 na`)
      }
    }
  }
  for (const [name, { vendors: users, items }] of Object.entries(contract.sameProgram ?? {})) {
    for (const id of items) {
      if (!known.has(id)) errs.push(`contract.json 的 sameProgram「${name}」有沒定義的項目「${id}」`)
      const said = users.map(u => [u, vendors[u]?.routes?.local?.items]).filter(([, own]) => WORKS.includes(own?.['mail-in']?.status)).map(([u, own]) => [u, own[id]?.status])
      if (new Set(said.map(([, s]) => s)).size > 1) errs.push(`「${id}」是 ${name} 共用的同一支程式，狀態要一樣：${said.map(([u, s]) => `${u} 寫 ${s}`).join('、')}`)
    }
  }
  return errs
}

export function gapsOf(data, { vendor, all = false } = {}) {
  const { contract, vendors } = data
  const rows = []
  for (const vendorId of contract.vendors) {
    if (vendor && vendor !== vendorId) continue
    for (const route of Object.keys(contract.routes)) {
      const caps = capsOf(data, vendorId, route)
      if (!caps) {
        const { status = 'cannot', why } = vendors[vendorId].routes[route]
        rows.push({ vendor: vendorId, label: vendors[vendorId].label, route, id: '*', name: '整種開法', status, why, issues: [], shared: false })
        continue
      }
      for (const i of contract.items) {
        const cap = caps[i.id]
        const shared = !vendors[vendorId].routes[route].own && i.sharedOn.includes(route)
        if (all || ['partial', 'ready', 'todo'].includes(cap.status)) rows.push({ vendor: vendorId, label: vendors[vendorId].label, route, id: i.id, name: i.name, status: cap.status, why: cap.why ?? '', issues: cap.issues ?? [], shared })
      }
    }
  }
  return rows
}
