import { assertEquals } from "jsr:@std/assert@1";
import { relayCall } from "./relay_entry_testkit.ts";
import { handleSiteRecordWrite } from "./site_write.ts";
import { sha256Hex } from "./signal.ts";

type Call = { fn: string; args: Record<string, unknown> };
function fake(data: unknown = { ok: true }, error: unknown = null) {
  const calls: Call[] = [];
  return {
    calls,
    deps: {
      sha256Hex,
      rpc: (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, args });
        return Promise.resolve({ data, error });
      },
    },
  };
}

const REL = { version: "0.3.40", released_on: "2026-12-14", items: ["新增：官網版本紀錄"], platforms: ["官網"], commit_sha: "abc1234" };
const KEY = "k".repeat(64);

Deno.test("金鑰寫入：只送雜湊與約定欄位給版本紀錄那一支函式", async () => {
  const f = fake({ ok: true, version: "0.3.40", created: true });
  const r = await handleSiteRecordWrite(f.deps, KEY, { ...REL, node: "別人", action: "site_meeting_add" });
  assertEquals(r, { status: 200, body: { ok: true, version: "0.3.40", created: true } });
  assertEquals(f.calls, [{ fn: "asn_relay_site_record_write", args: { p_key_hash: await sha256Hex(KEY), p_release: REL } }]);
});

Deno.test("金鑰寫入：長度不到 32 或超過 200 一律 401、不打資料庫；32 與 200 放行", async () => {
  const f = fake();
  for (const n of [1, 31, 201, 4000]) {
    const r = await handleSiteRecordWrite(f.deps, "k".repeat(n), REL);
    assertEquals([n, r.status, r.body.error], [n, 401, "unauthorized"]);
  }
  assertEquals(f.calls, []);
  for (const n of [32, 200]) assertEquals((await handleSiteRecordWrite(f.deps, "k".repeat(n), REL)).status, 200);
  assertEquals(f.calls.length, 2);
});

Deno.test("金鑰寫入：沒帶金鑰、格式不對都不打資料庫", async () => {
  const f = fake();
  for (const key of [null, ""]) assertEquals((await handleSiteRecordWrite(f.deps, key, REL)).status, 401);
  assertEquals((await handleSiteRecordWrite(f.deps, KEY, { ...REL, version: "v1" })).status, 400);
  assertEquals((await handleSiteRecordWrite(f.deps, KEY, { ...REL, items: ["<b>x</b>"] })).body.error, "unsafe_content");
  assertEquals((await handleSiteRecordWrite(f.deps, KEY, null)).status, 400);
  assertEquals(f.calls, []);
});

Deno.test("金鑰寫入：名單外 401、超過頻率 429、資料庫錯誤 500", async () => {
  for (const [data, error, status] of [[{ error: "unauthorized" }, null, 401], [{ error: "rate_limited" }, null, 429], [null, { message: "x" }, 500]] as const) {
    assertEquals((await handleSiteRecordWrite(fake(data, error).deps, KEY, REL)).status, status);
  }
});

const db = () => {
  const calls: string[] = [];
  return {
    calls,
    rpc: (fn: string) => {
      calls.push(fn);
      return Promise.resolve({ data: { error: "unauthorized" }, error: null });
    },
    ring: () => Promise.resolve(),
  };
};

Deno.test("進入點：site_record_write 不認節點金鑰，沒帶專用金鑰一律 401、不碰資料庫", async () => {
  const f = db();
  const r = await relayCall(f, { tenant: "t", node: "n" }, "site_record_write", REL);
  assertEquals([r.status, r.body.error], [401, "unauthorized"]);
  assertEquals(f.calls, []);
});

Deno.test("進入點：帶專用金鑰寫得到版本紀錄那一支函式", async () => {
  const f = db();
  const r = await relayCall(f, null, "site_record_write", REL, { "x-site-record-key": KEY });
  assertEquals(r.status, 401);
  assertEquals(f.calls, ["asn_relay_site_record_write"]);
});

Deno.test("進入點：只帶專用金鑰打別的動作一律 401，不碰資料庫", async () => {
  const f = db();
  for (const action of ["site_release_upsert", "site_meeting_add", "site_item_upsert", "send", "roster", "whoami", "invite", "nope"]) {
    const r = await relayCall(f, null, action, REL, { "x-site-record-key": KEY });
    assertEquals([action, r.status], [action, 401]);
  }
  assertEquals(f.calls, []);
});
