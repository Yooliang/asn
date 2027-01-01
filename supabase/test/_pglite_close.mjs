import { after, afterEach } from 'node:test'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const perTest = []
const shared = []

const KEEP_BUILT = 4
const builtAfter = new Map()

async function dumpSettled(db) {
  await db.exec('checkpoint')
  return db.dumpDataDir('none')
}

async function dumpAfter(steps) {
  const db = new fastClass()
  try {
    for (const sql of steps) await db.exec(sql)
    return await dumpSettled(db)
  } finally { await db.close() }
}

export function track(db) {
  perTest.push(db)
  const open = perTest.filter(x => !x.closed).length
  if (open > OPEN_MAX) throw new Error(`一項測試同時開著 ${open} 個資料庫，最多 ${OPEN_MAX} 個：迴圈裡逐個情境開的，改用 useThenClose(await world(…), fn)，用完就關（#7134）`)
  return db
}

/** 這個資料庫要給後面的測試繼續用：不在這項測試結束時關，整支跑完才關 */
export function keepUntilEnd(db) {
  const i = perTest.indexOf(db)
  if (i >= 0) perTest.splice(i, 1)
  if (!shared.includes(db)) shared.push(db)
  return db
}

const closeEach = list => Promise.allSettled(list.splice(0).map(db => db.close()))

export function closeAtEnd() {
  afterEach(() => closeEach(perTest))
  after(async () => { await closeEach(perTest); await closeEach(shared) })
}

let fastClass = null

async function seedDump(PGlite, base, dist) {
  const make = async () => {
    const seed = await PGlite.create(base)
    try {
      await seed.exec('update pg_database set datistemplate = false')
      for (const name of ['template0', 'template1']) await seed.exec(`drop database ${name}`)
      return await dumpSettled(seed)
    } finally { await seed.close() }
  }
  const dir = process.env.ROOT_TESTS_SHARED_DIR
  if (!dir || !fs.existsSync(dir)) return make()
  const ver = JSON.parse(fs.readFileSync(path.join(dist, '..', 'package.json'), 'utf8')).version
  const sizes = ['pglite.wasm', 'initdb.wasm', 'pglite.data'].map(f => fs.statSync(path.join(dist, f)).size).join('-')
  const file = path.join(dir, `pglite-seed-${ver}-${sizes}.tar`)
  try { return new Blob([fs.readFileSync(file)]) } catch { /* 還沒有，下面建 */ }
  const blob = await make()
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, Buffer.from(await blob.arrayBuffer()))
    fs.renameSync(tmp, file)
  } catch { try { fs.rmSync(tmp, { force: true }) } catch { /* 留給執行器整個目錄一起刪 */ } }
  return blob
}

/** 是不是「沒裝 PGlite」：只有這種才可以略過實跑，其他錯誤（升級後載不起來、wasm 壞掉…）都要讓測試失敗 */
export function isPgliteMissing(err) {
  const code = err?.code
  return (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') && String(err?.message ?? '').includes('@electric-sql/pglite')
}

/** 載入 PGlite 並回傳加速版的類別；沒裝 PGlite 回 null（呼叫端略過實跑），其他錯誤照丟 */
export async function fastPGlite() {
  if (fastClass) return fastClass
  let PGlite
  try { ({ PGlite } = await import('@electric-sql/pglite')) } catch (e) { if (isPgliteMissing(e)) return null; throw e }
  const dist = path.dirname(createRequire(import.meta.url).resolve('@electric-sql/pglite'))
  const [pgliteWasmModule, initdbWasmModule] = await Promise.all(['pglite.wasm', 'initdb.wasm'].map(f => WebAssembly.compile(fs.readFileSync(path.join(dist, f)))))
  const fsBundle = new Blob([fs.readFileSync(path.join(dist, 'pglite.data'))])
  const startParams = [...PGlite.defaultStartParams, '-c', 'shared_buffers=16MB']
  const base = { pgliteWasmModule, initdbWasmModule, fsBundle, startParams, initDbStartParams: ['--wal-segsize=1'] }
  const fast = { ...base, loadDataDir: await seedDump(PGlite, base, dist) }
  fastClass = class FastPGlite extends PGlite {
    constructor(...args) {
      super(...(args[0]?.loadDataDir ? [{ ...fast, ...args[0] }] : args.length ? args : [fast]))
    }

    static async after(steps, options = {}) {
      const key = steps.join('\0')
      if (!builtAfter.has(key)) {
        if (builtAfter.size >= KEEP_BUILT) builtAfter.delete(builtAfter.keys().next().value)
        builtAfter.set(key, dumpAfter(steps))
      }
      return new fastClass({ ...options, loadDataDir: await builtAfter.get(key) })
    }
  }
  return fastClass
}

const OPEN_MAX = 8

export async function useThenClose(world, run) {
  const db = world?.db ?? world
  if (typeof db?.close !== 'function') throw new TypeError('useThenClose 要資料庫，或帶 db 的測試環境')
  try { return await run(world) } finally {
    const i = perTest.indexOf(db)
    if (i >= 0) perTest.splice(i, 1)
    if (!db.closed) await db.close()
  }
}
