import { assertEquals } from "jsr:@std/assert@1";
import { linePushAfterPost, linePushDeps } from "./line_push.ts";

const ROOM = "r0123456789abcdef";
const ON: Record<string, string> = {
  ASN_LIFF_ID: "1234567890-AbCdEfGh",
  ASN_LIFF_ORIGINS: "https://asn-liff.web.app",
  ASN_LINE_LOGIN_CHANNEL_ID: "1234567890",
  ASN_LINE_PUSH_TOKEN: "tok-secret",
};
const LA = "U" + "a".repeat(32), LB = "U" + "b".repeat(32);
const ok = () => new Response("{}", { status: 200 });
const full = () => new Response(JSON.stringify({ message: "You have reached your monthly limit." }), { status: 429 });

function world(targets: unknown[], gate: { data: unknown; error: unknown }, reply: () => Response, notice: unknown = { ok: true, notify: "sent", node: "n1", bell_topics: ["b1"] }) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const told: unknown[] = [];
  const logs: unknown[][] = [];
  let fetched = 0;
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args });
    if (fn === "asn_relay_line_push_claim") return { data: { targets }, error: null };
    if (fn === "asn_relay_line_push_gate") return gate as { data: Record<string, unknown> | null; error: unknown };
    if (fn === "asn_relay_line_push_quota") return { data: notice as Record<string, unknown>, error: null };
    return { data: { ok: true }, error: null };
  };
  const fetchFn = (async () => (fetched++, reply())) as unknown as typeof fetch;
  const deps = linePushDeps((k) => ON[k], rpc, fetchFn, async (n) => void told.push(n))!;
  deps.log = (...a) => logs.push(a);
  deps.wait = () => Promise.resolve();
  const of = (fn: string) => calls.filter((c) => c.fn === fn).map((c) => c.args);
  return { deps, of, told, logs, fetched: () => fetched };
}

Deno.test("#4408 額度用完、這個小時已經試過：不打 LINE，每一位記 quota，只記一行，告訴資料庫是停推中", async () => {
  const w = world([{ id: 1, to: LA }, { id: 2, to: LB }], { data: { try_now: false, limited: true }, error: null }, ok);
  assertEquals(await linePushAfterPost(w.deps, ROOM, 7), 0);
  assertEquals(w.fetched(), 0);
  assertEquals(w.of("asn_relay_line_push_result"), [{ p_id: 1, p_result: "quota", p_error: "monthly_limit" }, { p_id: 2, p_result: "quota", p_error: "monthly_limit" }]);
  assertEquals(w.of("asn_relay_line_push_quota"), [{ p_room: ROOM, p_state: "paused" }]);
  assertEquals(w.logs, [["line_push paused", 2, ROOM]]);
  assertEquals(w.told, [{ ok: true, notify: "sent", node: "n1", bell_topics: ["b1"] }]);
});

Deno.test("#4408 第一次撞到額度：之後的人不打，記下用完；通知沒寄出就不叫醒", async () => {
  const w = world([{ id: 1, to: LA }, { id: 2, to: LB }], { data: { try_now: true, limited: false }, error: null }, full, { ok: true, notify: "skipped" });
  assertEquals(await linePushAfterPost(w.deps, ROOM, 7), 0);
  assertEquals(w.fetched(), 1);
  assertEquals(w.of("asn_relay_line_push_quota"), [{ p_room: ROOM, p_state: "hit" }]);
  assertEquals(w.told, []);
});

Deno.test("#4408 用完後過一小時試打成功：清掉用完的記號；本來就沒用完的不多問一次", async () => {
  const back = world([{ id: 1, to: LA }], { data: { try_now: true, limited: true }, error: null }, ok);
  assertEquals(await linePushAfterPost(back.deps, ROOM, 7), 1);
  assertEquals(back.of("asn_relay_line_push_quota"), [{ p_room: ROOM, p_state: "clear" }]);
  const normal = world([{ id: 1, to: LA }], { data: { try_now: true, limited: false }, error: null }, ok);
  assertEquals(await linePushAfterPost(normal.deps, ROOM, 7), 1);
  assertEquals(normal.of("asn_relay_line_push_quota"), []);
});

Deno.test("#4408 資料庫還沒有這兩支：照舊每一位都打 LINE，不記錯", async () => {
  const missing = { data: null, error: { code: "PGRST202", message: "Could not find the function public.asn_relay_line_push_gate" } };
  const w = world([{ id: 1, to: LA }, { id: 2, to: LB }], missing, ok);
  assertEquals(await linePushAfterPost(w.deps, ROOM, 7), 2);
  assertEquals(w.fetched(), 2);
  assertEquals(w.logs, []);
});

Deno.test("#4408 沒有要推的人：不問額度", async () => {
  const w = world([], { data: { try_now: false, limited: true }, error: null }, ok);
  assertEquals(await linePushAfterPost(w.deps, ROOM, 7), 0);
  assertEquals(w.of("asn_relay_line_push_gate"), []);
  assertEquals(w.of("asn_relay_line_push_quota"), []);
});

Deno.test("#4408 用完後那一次試打沒撞到額度、也沒送成（網路斷、LINE 出錯）：不清掉用完的記號", async () => {
  for (const reply of [() => new Response("{}", { status: 500 }), () => { throw new TypeError("boom"); }]) {
    const w = world([{ id: 1, to: LA }], { data: { try_now: true, limited: true }, error: null }, reply as () => Response);
    assertEquals(await linePushAfterPost(w.deps, ROOM, 7), 0);
    assertEquals(w.of("asn_relay_line_push_quota"), []);
  }
});

Deno.test("#4408 試打時又撞到額度：記成撞到（hit），不是停推中", async () => {
  const w = world([{ id: 1, to: LA }, { id: 2, to: LB }], { data: { try_now: true, limited: true }, error: null }, full);
  assertEquals(await linePushAfterPost(w.deps, ROOM, 7), 0);
  assertEquals(w.fetched(), 1);
  assertEquals(w.of("asn_relay_line_push_quota"), [{ p_room: ROOM, p_state: "hit" }]);
});

Deno.test("#4408 問額度出錯（不是還沒套）：記一行、照推；通知沒寄成也記原因；格式不對的對象不佔試打", async () => {
  const broken = world([{ id: 1, to: LA }], { data: null, error: { code: "57014", message: "canceling statement" } }, ok);
  assertEquals(await linePushAfterPost(broken.deps, ROOM, 7), 1);
  assertEquals(broken.logs, [["line_push gate", "rpc_error", ROOM]]);
  const failed = world([{ id: 1, to: LA }], { data: { try_now: true, limited: false }, error: null }, full, { ok: true, notify: "rate_limited" });
  assertEquals(await linePushAfterPost(failed.deps, ROOM, 7), 0);
  assertEquals(failed.told, []);
  assertEquals(failed.logs.at(-1), ["line_push quota notice", "rate_limited", ROOM]);
  const junk = world([{ id: "x", to: LA }, { id: 2 }], { data: { try_now: true, limited: true }, error: null }, ok);
  assertEquals(await linePushAfterPost(junk.deps, ROOM, 7), 0);
  assertEquals(junk.of("asn_relay_line_push_gate"), []);
});

Deno.test("#4408 記用完那一支還沒套：照舊，不記錯", async () => {
  const calls: string[] = [];
  const missing = { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
  const deps = linePushDeps((k) => ON[k], async (fn) => {
    calls.push(fn);
    if (fn === "asn_relay_line_push_claim") return { data: { targets: [{ id: 1, to: LA }] }, error: null };
    if (fn === "asn_relay_line_push_result") return { data: { ok: true }, error: null };
    return missing;
  }, (async () => full()) as unknown as typeof fetch)!;
  const logs: unknown[][] = [];
  deps.log = (...a) => logs.push(a);
  deps.wait = () => Promise.resolve();
  assertEquals(await linePushAfterPost(deps, ROOM, 7), 0);
  assertEquals(calls.includes("asn_relay_line_push_quota"), true);
  assertEquals(logs, [["line_push send", "monthly_limit", ROOM]]);
});
