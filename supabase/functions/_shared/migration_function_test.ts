// 測試共用：取資料庫函式的「現行定義」。檔名以 _test.ts 結尾，掃原始碼的守門才會當它是測試檔。
// 現行定義＝migrations 裡最後一次用現在名字建立的那份；改名之後沒再重建過的函式，本體還是改名前用舊名建立的那份（改名只換名字不換本體）。
import { assert } from "jsr:@std/assert@1";

export const MIGRATIONS = new URL("../../migrations/", import.meta.url);
export const RENAME = "20261023040000_asn_relay_rename.sql";

export const readMigration = async (name: string): Promise<string> => (await Deno.readTextFile(new URL(name, MIGRATIONS))).replace(/\r\n/g, "\n");

export const migrationNames = (): string[] => [...Deno.readDirSync(MIGRATIONS)].map((e) => e.name).filter((n) => n.endsWith(".sql")).sort();

async function findLast(files: string[], fn: string): Promise<string | null> {
  let found: string | null = null;
  for (const f of files) {
    const sql = await readMigration(f);
    for (const m of sql.matchAll(new RegExp(`create (?:or replace )?function public\\.${fn}\\(`, "gi"))) {
      const open = /as (\$\w*\$)/i.exec(sql.slice(m.index));
      assert(open, `${f} ${fn} 找不到函式本體`);
      const end = sql.indexOf(open[1], m.index + open.index + open[0].length);
      assert(end > 0, `${f} ${fn} 函式本體沒有結尾`);
      found = sql.slice(m.index, end);
    }
  }
  return found;
}

/** public.asn_relay_<suffix> 現行定義（函式開頭到本體結尾） */
export async function latestFunction(suffix: string): Promise<string> {
  const names = migrationNames();
  const now = await findLast(names, `asn_relay_${suffix}`);
  if (now) return now;
  assert((await readMigration(RENAME)).includes(`('irori_relay_${suffix}',`), `改名清單缺 ${suffix}`);
  const before = await findLast(names.filter((n) => n < RENAME), `irori_relay_${suffix}`);
  assert(before, `找不到 ${suffix} 的定義`);
  return before;
}
