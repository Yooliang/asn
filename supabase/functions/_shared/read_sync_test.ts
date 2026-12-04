// 執行：SUPABASE_URL=http://x SUPABASE_SERVICE_ROLE_KEY=x deno test -A supabase/functions/_shared/
import { assert, assertEquals } from "jsr:@std/assert@1";
import type { LaunchDeps } from "./launch.ts";
import { parseReadSync, READ_SYNC_MAX_MARKS, requestReadSync } from "./read_sync.ts";

type Call = { fn: string; args: Record<string, unknown> };
function fakeDeps(answer: (c: Call) => { data?: unknown; error?: unknown } = () => ({ data: { ok: true, marks: { k1x: 5 } } })) {
  const calls: Call[] = [];
  const rings: string[] = [];
  const deps: LaunchDeps = {
    rpc: (fn, args) => {
      calls.push({ fn, args });
      const r = answer({ fn, args });
      return Promise.resolve({ data: r.data ?? null, error: r.error ?? null });
    },
    ring: (t) => {
      rings.push(t);
      return Promise.resolve();
    },
  };
  return { deps, calls, rings };
}
const USER = "99999999-9999-9999-9999-999999999999";

Deno.test("沒有本人簽章：401，完全不打資料庫", async () => {
  const { deps, calls } = fakeDeps();
  const r = await requestReadSync(deps, "P", { marks: [] }, null);
  assertEquals([r.status, r.body.error], [401, "unauthorized"]);
  assertEquals(calls, []);
});

Deno.test("parseReadSync：可省略／空陣列；多餘欄位丟掉；壞格式在進資料庫前擋下", () => {
  assertEquals(parseReadSync(null), { marks: [], dropped: [] });
  assertEquals(parseReadSync({}), { marks: [], dropped: [] });
  assertEquals(parseReadSync({ marks: [{ key: "n:H/a", at: 1700000000000.9, extra: 1 }] }), { marks: [{ key: "n:H/a", at: 1700000000000 }], dropped: [] });
  // 名單層級照舊整份拒（壞的單筆改成只丟那一筆，見下一支測試）
  for (const bad of [
    [], "x", { marks: "x" },
    { marks: Array.from({ length: READ_SYNC_MAX_MARKS + 1 }, (_, i) => ({ key: `n:H/${i}`, at: 5 })) },
  ]) assertEquals(parseReadSync(bad as never), { error: "bad_request" }, JSON.stringify(bad).slice(0, 80));
  assertEquals((parseReadSync({ marks: Array.from({ length: READ_SYNC_MAX_MARKS }, (_, i) => ({ key: `n:H/${i}`, at: 5 })) }) as { marks: unknown[] }).marks.length, READ_SYNC_MAX_MARKS);
});

Deno.test("parseReadSync：壞的那一筆只丟那一筆（#2511），原因代碼逐一，好的照收", () => {
  const good = { key: "n:H/a", at: 5 };
  const cases: [unknown, string][] = [
    [null, "not_object"], [[], "not_object"], ["x", "not_object"],
    [{ key: "ab", at: 5 }, "bad_key"], [{ key: "x".repeat(141), at: 5 }, "bad_key"], [{ key: "a\nb", at: 5 }, "bad_key"],
    [{ key: "a\u007fb", at: 5 }, "bad_key"], [{ key: 5, at: 5 }, "bad_key"], [{ at: 5 }, "bad_key"],
    [{ key: "abc", at: 0 }, "bad_at"], [{ key: "abc", at: -1 }, "bad_at"], [{ key: "abc", at: "5" }, "bad_at"],
    [{ key: "abc", at: 4102444800001 }, "bad_at"], [{ key: "abc" }, "bad_at"], [{ key: "abc", at: Infinity }, "bad_at"],
  ];
  for (const [bad, reason] of cases) {
    assertEquals(parseReadSync({ marks: [good, bad, { key: "n:H/b", at: 6 }] }), { marks: [good, { key: "n:H/b", at: 6 }], dropped: [reason] }, JSON.stringify(bad));
  }
  assertEquals(parseReadSync({ marks: [null, { key: "abc", at: 0 }] }), { marks: [], dropped: ["not_object", "bad_at"] }, "全壞：收下的是空的");
});

Deno.test("有丟：Edge 與資料庫的 dropped 合併回傳；沒丟時回應逐字相同；全壞仍打資料庫取回已存的；log 不含鍵", async () => {
  const warns: unknown[][] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { warns.push(a); };
  try {
    const clean = await requestReadSync(fakeDeps().deps, "P", { marks: [{ key: "k1x", at: 5 }] }, USER);
    assertEquals(clean.body, { ok: true, marks: { k1x: 5 } });
    assertEquals(warns, []);
    const f = fakeDeps(() => ({ data: { ok: true, marks: { k1x: 5 }, dropped: 1, dropped_reasons: ["bad_at"] } }));
    const r = await requestReadSync(f.deps, "P", { marks: [{ key: "k1x", at: 5 }, { key: "secretkey\nx", at: 5 }] }, USER);
    assertEquals(r.status, 200);
    assertEquals(r.body, { ok: true, marks: { k1x: 5 }, dropped: 2, dropped_reasons: ["bad_key", "bad_at"] });
    assertEquals(f.calls[0].args.p_marks, [{ key: "k1x", at: 5 }], "壞的那一筆沒送進資料庫");
    assertEquals(warns.length, 1);
    assert(!JSON.stringify(warns).includes("secretkey") && !JSON.stringify(warns).includes("k1x"), "log 不含鍵的原文");
    assertEquals(warns[0][2], { dropped_total: 2, reasons: { bad_key: 1, bad_at: 1 } });
    const all = fakeDeps(() => ({ data: { ok: true, marks: { old: 9 } } }));
    const x = await requestReadSync(all.deps, "P", { marks: [{ key: "a", at: 5 }] }, USER);
    assertEquals(x.body, { ok: true, marks: { old: 9 }, dropped: 1, dropped_reasons: ["bad_key"] });
    assertEquals(all.calls[0].args.p_marks, []);
    const odd = await requestReadSync(fakeDeps(() => ({ data: { ok: true, dropped: "x", dropped_reasons: 5 } })).deps, "P", {}, USER);
    assertEquals(odd.body, { ok: true, marks: {} });
  } finally {
    console.warn = orig;
  }
});

Deno.test("帶簽章呼叫資料庫函式（用 asn_relay_ 新名），回整個帳號的已讀位置，不敲門鈴", async () => {
  const { deps, calls, rings } = fakeDeps();
  const r = await requestReadSync(deps, "P", { marks: [{ key: "k1x", at: 5 }] }, USER);
  assertEquals([r.status, r.body], [200, { ok: true, marks: { k1x: 5 } }]);
  assertEquals(calls, [{ fn: "asn_relay_read_sync", args: { p_actor: "P", p_signed_user: USER, p_marks: [{ key: "k1x", at: 5 }] } }]);
  assertEquals(rings, []);
});

Deno.test("資料庫錯誤碼對應；資料庫例外是 500", async () => {
  for (const [code, status] of [["forbidden", 403], ["rate_limited", 429], ["bad_request", 400]] as const) {
    const x = await requestReadSync(fakeDeps(() => ({ data: { error: code } })).deps, "P", { marks: [] }, USER);
    assertEquals([x.status, x.body.error], [status, code]);
  }
  const boom = await requestReadSync(fakeDeps(() => ({ error: { message: "x" } })).deps, "P", {}, USER);
  assertEquals([boom.status, boom.body.error], [500, "internal"]);
  const odd = await requestReadSync(fakeDeps(() => ({ data: { ok: true } })).deps, "P", {}, USER);
  assertEquals(odd.body, { ok: true, marks: {} });
});

Deno.test("parseReadSync（#2479 B5）：p_ 開頭的鍵必須就是夥伴編號格式，其餘 p_ 開頭的丟掉（bad_key）；名字鍵、群組鍵照收", () => {
  const id = "p_0123456789abcdef0123";
  const r = parseReadSync({ marks: [
    { key: id, at: 5 }, { key: "p_short", at: 5 }, { key: "p_0123456789ABCDEF0123", at: 5 }, { key: id + "0", at: 5 },
    { key: `n:H/${id}`, at: 5 }, { key: "g:room-1", at: 5 }, { key: "n:H/", at: 5 },
  ] }) as { marks: { key: string }[]; dropped: string[] };
  assertEquals(r.marks.map((m) => m.key), [id, `n:H/${id}`, "g:room-1", "n:H/"]);
  assertEquals(r.dropped, ["bad_key", "bad_key", "bad_key"]);
});

Deno.test("後台入口只在 read_sync 讀本人簽章，且沒簽章不會被當成其他動作", async () => {
  const idx = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  assert(/action === "read_sync"\) \{[\s\S]*?signedUserId\(accountDeps\.verifyJwt, req\.headers\.get\(SIGN_HEADER\)\)[\s\S]*?requestReadSync\(/.test(idx));
});
