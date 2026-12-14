// 夥伴名字上限在後台函式端只有一份數字（partner_name.ts 的 PARTNER_NAME_MAX）：夥伴同步與接班請求的名字長度都照它，不再自己宣告一份。
import { assertEquals } from "jsr:@std/assert@1";
import { PARTNER_NAME_MAX } from "./partner_name.ts";
import { parsePartnerSync, parseSucceed } from "./partners.ts";

Deno.test("partners.ts 引用 PARTNER_NAME_MAX，沒有自己另外宣告一份名字上限", async () => {
  const src = await Deno.readTextFile(new URL("./partners.ts", import.meta.url));
  assertEquals(/import \{ PARTNER_NAME_MAX \} from "\.\/partner_name\.ts";/.test(src), true);
  assertEquals(/const NAME_MAX\b/.test(src), false);
  assertEquals(/\bNAME_MAX\b/.test(src.replace(/PARTNER_NAME_MAX/g, "")), false, "只剩 PARTNER_NAME_MAX");
});

Deno.test("名單與接班請求的名字長度界線＝PARTNER_NAME_MAX：剛好收下、多一個字就丟（中文照字數）", () => {
  const ok = "字".repeat(PARTNER_NAME_MAX), over = "字".repeat(PARTNER_NAME_MAX + 1);
  const r = parsePartnerSync({ windows: [{ name: ok }, { name: over }] })!;
  assertEquals(r.windows.map((w) => w.name), [ok]);
  assertEquals(r.dropped, [over]);
  const node = "wrk9b2", pred = "p_" + "a".repeat(20);
  assertEquals(parseSucceed({ predecessor: pred, node, name: ok })?.name, ok);
  assertEquals(parseSucceed({ predecessor: pred, node, name: over }), null);
});
