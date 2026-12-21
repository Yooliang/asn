import { assert, assertEquals } from "jsr:@std/assert@1";
import { type AccountDeps, handleAccountAction } from "./account.ts";
import { WEB_IDLE_DEFAULT, WEB_IDLE_OPTIONS, WEB_MAX_AGE_DAYS } from "./web_idle.ts";

const UID = "3f2b7c1e-9a41-4c1b-8d52-0a6f6c7e1b10";
const JWT = "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlLXNpZ25hdHVyZQ";

type Call = { fn: string; args: Record<string, unknown> };
function fake(reply: (fn: string, args: Record<string, unknown>) => { data?: unknown; error?: unknown }) {
  const calls: Call[] = [];
  const deps: AccountDeps = {
    verifyJwt: (t) => Promise.resolve(t === JWT ? { id: UID, email: "a@example.com", name: "阿明" } : null),
    rpc: (fn, args) => { calls.push({ fn, args }); const r = reply(fn, args); return Promise.resolve({ data: r.data ?? null, error: r.error ?? null }); },
    sha256Hex: (s) => Promise.resolve("h" + s),
    newSecrets: () => ({ key: "k", bellTopic: "b" }),
  };
  return { deps, calls };
}
const settings = (deps: AccountDeps, body: unknown) => handleAccountAction(deps, "account_settings", `Bearer ${JWT}`, null, body);

const ok = (fn: string, args: Record<string, unknown>) => {
  if (fn === "asn_account_settings") return { data: { ai_wake_limit: 5 } };
  return { data: { web_idle_minutes: (args.p_minutes as number | null) ?? 240 } };
};

Deno.test("帳號設定：讀取時一併回目前的閒置登出分鐘數；沒帶就不改（只讀，p_minutes 是 null）", async () => {
  const f = fake(ok);
  const r = await settings(f.deps, {});
  assertEquals(r.status, 200);
  assertEquals(r.body.web_idle_minutes, 240);
  assertEquals(f.calls.find((c) => c.fn === "asn_account_web_idle")?.args, { p_user: UID, p_minutes: null });
});

Deno.test("帳號設定：六個選項都收並寫進去；其他值（30 分、字串、小數、不在名單）400，不打資料庫", async () => {
  for (const m of WEB_IDLE_OPTIONS) {
    const f = fake(ok);
    const r = await settings(f.deps, { web_idle_minutes: m });
    assertEquals(r.status, 200);
    assertEquals(r.body.web_idle_minutes, m);
    assertEquals(f.calls.find((c) => c.fn === "asn_account_web_idle")?.args.p_minutes, m);
  }
  for (const bad of [30, 0, -60, 61, "60", 60.5, true, [60], 99999]) {
    const f = fake(ok);
    assertEquals((await settings(f.deps, { web_idle_minutes: bad })).status, 400, JSON.stringify(bad));
    assertEquals(f.calls.length, 0);
  }
});

Deno.test("帳號設定：資料庫還沒套新版時，讀取照常（只是沒有這個欄位）；寫入就明確 500", async () => {
  const old = (fn: string) => fn === "asn_account_settings" ? { data: { ai_wake_limit: 5 } } : { error: { message: "missing" } };
  const f = fake(old);
  const r = await settings(f.deps, {});
  assertEquals(r.status, 200);
  assert(!("web_idle_minutes" in r.body));
  assertEquals((await settings(fake(old).deps, { web_idle_minutes: 240 })).status, 500);
});

Deno.test("後台與這裡的常數一份：選項、預設、總時長天數跟 migration 逐項相同", () => {
  const sql = Deno.readTextFileSync(new URL("../../migrations/20261221545000_web_idle_choice.sql", import.meta.url));
  const opts = sql.match(/web_idle_options\(\) returns integer\[\][\s\S]*?array\[([^\]]+)\]/)![1].split(",").map((x) => Number(x.trim()));
  assertEquals(opts, [...WEB_IDLE_OPTIONS]);
  assertEquals(Number(sql.match(/web_idle_default\(\) returns integer[\s\S]*?select (\d+);/)![1]), WEB_IDLE_DEFAULT);
  assertEquals(Number(sql.match(/web_max_age\(\) returns interval[\s\S]*?interval '(\d+) days'/)![1]), WEB_MAX_AGE_DAYS);
  assert(WEB_IDLE_OPTIONS.includes(WEB_IDLE_DEFAULT));
});

Deno.test("帳號設定：讀取時查閒置登出失敗（例如資料庫還沒套新 migration）：照常回 200 不帶這個欄位，但記一行 log", async () => {
  const f = fake((fn, args) => (fn === "asn_account_web_idle" ? { error: { code: "42883" } } : ok(fn, args)));
  const logs: unknown[][] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { logs.push(a); };
  let r;
  try {
    r = await settings(f.deps, {});
  } finally {
    console.error = orig;
  }
  assertEquals(r.status, 200);
  assertEquals("web_idle_minutes" in r.body, false);
  assertEquals(r.body.ai_wake_limit, 5);
  assert(logs.some((l) => l[0] === "account_settings web_idle read"), JSON.stringify(logs));
});
