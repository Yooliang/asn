// 發 relay 函式前的對帳（asn#2798）：這份程式裡的 migration，正式庫套齊了沒有。唯讀。
//   node supabase/tools/schema-check.mjs
// 結束碼：0 一致；1 有缺或不同；2 沒對成。1 和 2 都不要發 relay 函式。
// 看不到的：只改資料、排程、觸發器、權限、RLS 的 migration。
// 這支一載入就對帳，函式在 schema-lib.mjs。不要改成「判斷是不是直接執行」：經連結路徑執行時會判錯，
// 變成什麼都沒做卻回 0。
import { actualSchema, compare, expectedSchema, migrationFiles, report } from './schema-lib.mjs'

process.exitCode = 2 // 沒走到最後就算沒對成
try {
  const { PGlite } = await import('@electric-sql/pglite')
  const actual = actualSchema()
  const diff = compare(await expectedSchema(PGlite, migrationFiles()), actual)
  console.log(report(diff))
  process.exitCode = diff.length ? 1 : 0
} catch (e) {
  console.error(`對帳沒做成，不要發 relay 函式：${String(e?.stderr || e?.message || e).trim().slice(0, 600)}`)
  if (String(e?.code).includes('MODULE_NOT_FOUND')) console.error('缺 pglite：在倉庫根目錄跑 npm i --no-save --no-package-lock @electric-sql/pglite@0.5.13')
}
