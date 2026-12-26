import { assert, assertEquals } from "jsr:@std/assert@1";
import { LINE_PUSH_API, LINE_PUSH_DAY_MAX, LINE_PUSH_READ_WAIT_MS, LINE_PUSH_TEXT, LINE_PUSH_TIMEOUT_MS, linePushAfterPost, linePushDeps, linePushText } from "./line_push.ts";
import { liffRoomUrl } from "./groups.ts";
import { postMessage, type RoomDeps } from "./rooms.ts";

const ROOM = "r0123456789abcdef";
const LIFF = "1234567890-AbCdEfGh";
const ON: Record<string, string> = {
  ASN_LIFF_ID: LIFF,
  ASN_LIFF_ORIGINS: "https://asn-liff.web.app",
  ASN_LINE_LOGIN_CHANNEL_ID: "1234567890",
  ASN_LINE_PUSH_TOKEN: "tok-secret",
};
const envOf = (o: Record<string, string>) => (k: string) => o[k];
const LA = "U" + "a".repeat(32), LB = "U" + "b".repeat(32), LC = "U" + "c".repeat(32);

type Call = { fn: string; args: Record<string, unknown> };
function world(targets: unknown[], replies: (() => Response | Promise<Response>)[]) {
  const calls: Call[] = [];
  const sent: { url: string; init: RequestInit }[] = [];
  const logs: unknown[][] = [];
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args });
    return fn === "asn_relay_line_push_claim" ? { data: { targets }, error: null } : { data: { ok: true }, error: null };
  };
  let i = 0;
  const fetchFn = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return await replies[Math.min(i++, replies.length - 1)]();
  }) as unknown as typeof fetch;
  const deps = linePushDeps(envOf(ON), rpc, fetchFn)!;
  deps.log = (...a) => logs.push(a);
  deps.wait = () => Promise.resolve();
  return { deps, calls, sent, logs, results: () => calls.filter((c) => c.fn === "asn_relay_line_push_result").map((c) => c.args) };
}
const ok = () => new Response("{}", { status: 200 });

Deno.test("#4408 沒設推播金鑰或 LIFF 三件組少一個：整條不推，連資料庫都不問", async () => {
  for (const k of Object.keys(ON)) {
    const env = { ...ON };
    delete env[k];
    let asked = 0;
    const deps = linePushDeps(envOf(env), async () => (asked++, { data: null, error: null }));
    assertEquals(deps, null, k);
    assertEquals(await linePushAfterPost(deps, ROOM, 3), 0);
    assertEquals(asked, 0);
  }
});

Deno.test("#4408 網址是 LIFF 的 /c/〈群組代號〉；群組代號格式不對就不推", () => {
  const url = liffRoomUrl(envOf(ON))!;
  assertEquals(url(ROOM), `https://liff.line.me/${LIFF}/c/${ROOM}`);
  assertEquals(url("../x"), null);
  assertEquals(liffRoomUrl(envOf({ ...ON, ASN_LIFF_ID: "" })), null);
});

Deno.test("#4408 每人送一則固定字加網址，不帶訊息原文；金鑰只放 Authorization；結果逐筆寫回", async () => {
  const w = world([{ id: 1, to: LA }, { id: 2, to: LB }], [ok]);
  assertEquals(await linePushAfterPost(w.deps, ROOM, 7), 2);
  assertEquals(w.calls[0], { fn: "asn_relay_line_push_claim", args: { p_room: ROOM, p_seq: 7, p_day_max: LINE_PUSH_DAY_MAX } });
  assertEquals(w.sent.map((s) => s.url), [LINE_PUSH_API, LINE_PUSH_API]);
  const body = JSON.parse(String(w.sent[0].init.body));
  assertEquals(body, { to: LA, messages: [{ type: "text", text: `${LINE_PUSH_TEXT}\nhttps://liff.line.me/${LIFF}/c/${ROOM}` }] });
  assertEquals(linePushText("x"), `${LINE_PUSH_TEXT}\nx`);
  assertEquals((w.sent[0].init.headers as Record<string, string>).authorization, "Bearer tok-secret");
  assert(!String(w.sent[0].init.body).includes("tok-secret"));
  assertEquals(w.results(), [{ p_id: 1, p_result: "sent", p_error: null }, { p_id: 2, p_result: "sent", p_error: null }]);
  assertEquals(w.logs, []);
});

Deno.test("#4408 本月額度用完：之後的人不再打 LINE，記成 quota；其他錯誤記碼、不重試；紀錄不帶 LINE 代號與金鑰", async () => {
  const w = world([{ id: 1, to: LA }, { id: 2, to: LB }, { id: 3, to: LC }], [
    () => new Response(JSON.stringify({ message: "Invalid reply token" }), { status: 400 }),
    () => new Response(JSON.stringify({ message: "You have reached your monthly limit." }), { status: 429 }),
    ok,
  ]);
  assertEquals(await linePushAfterPost(w.deps, ROOM, 9), 0);
  assertEquals(w.sent.length, 2);
  assertEquals(w.results(), [
    { p_id: 1, p_result: "failed", p_error: "http_400" },
    { p_id: 2, p_result: "quota", p_error: "monthly_limit" },
    { p_id: 3, p_result: "quota", p_error: "monthly_limit" },
  ]);
  const text = JSON.stringify(w.logs);
  for (const s of [LA, LB, LC, "tok-secret"]) assert(!text.includes(s), s);
});

Deno.test("#4408 網路斷、429 但不是額度：記 failed，一次就停", async () => {
  const w = world([{ id: 1, to: LA }, { id: 2, to: LB }], [
    () => Promise.reject(new TypeError("boom")),
    () => new Response(JSON.stringify({ message: "rate limit" }), { status: 429 }),
  ]);
  assertEquals(await linePushAfterPost(w.deps, ROOM, 2), 0);
  assertEquals(w.sent.length, 2);
  assertEquals(w.results(), [{ p_id: 1, p_result: "failed", p_error: "network" }, { p_id: 2, p_result: "failed", p_error: "http_429" }]);
});

Deno.test("#4408 打 LINE 推播有逾時：帶 AbortSignal，逾時中斷記 failed、後面的人照推", async () => {
  assert(LINE_PUSH_TIMEOUT_MS > 0);
  const w = world([{ id: 1, to: LA }, { id: 2, to: LB }], [
    () => Promise.reject(new DOMException("timed out", "TimeoutError")),
    ok,
  ]);
  assertEquals(await linePushAfterPost(w.deps, ROOM, 4), 1);
  assertEquals(w.sent.length, 2);
  for (const s of w.sent) assert(s.init.signal instanceof AbortSignal);
  assertEquals(w.results(), [{ p_id: 1, p_result: "failed", p_error: "network" }, { p_id: 2, p_result: "sent", p_error: null }]);
});

Deno.test("#4408 資料庫還沒套這張：記 rpc_missing、不打 LINE、不丟錯", async () => {
  const logs: unknown[][] = [];
  let fetched = 0;
  const deps = linePushDeps(envOf(ON), async () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function public.asn_relay_line_push_claim" } }), (() => (fetched++, ok())) as unknown as typeof fetch)!;
  deps.log = (...a) => logs.push(a);
  deps.wait = () => Promise.resolve();
  assertEquals(await linePushAfterPost(deps, ROOM, 1), 0);
  assertEquals(fetched, 0);
  assertEquals(logs, [["line_push claim", "rpc_missing", ROOM]]);
});

Deno.test("#4408 群組發言成功、敲完門鈴後才交給推播；發言失敗不推", async () => {
  const order: string[] = [];
  const mk = (postErr: boolean): RoomDeps => ({
    rpc: async (fn) => {
      if (fn === "asn_relay_room_members") return { data: { members: [] }, error: null };
      return postErr ? { data: { error: "not_member" }, error: null } : { data: { seq: 5, bell_topics: ["b1"] }, error: null };
    },
    ring: async () => void order.push("ring"),
    rosterHas: async () => true,
    afterPost: (room, seq) => void order.push(`push:${room}:${seq}`),
  });
  assertEquals((await postMessage(mk(false), { node: "n1" }, ROOM, "hi")).status, 200);
  assertEquals(order, ["ring", `push:${ROOM}:5`]);
  order.length = 0;
  assert((await postMessage(mk(true), { node: "n1" }, ROOM, "hi")).status >= 400);
  assertEquals(order, []);
});

Deno.test("#4408 接線：relay 只在設好時掛 afterPost，背景送出不擋發言回應", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  assert(src.includes("linePushDeps((k) => Deno.env.get(k)"));
  assert(src.includes("const afterPost = LINE_PUSH ? (room: string, seq: number | null) => signal.background(linePushAfterPost(LINE_PUSH, room, seq)) : undefined;"));
});

async function* walk(dir: URL): AsyncGenerator<URL> {
  for await (const { name: file, isDirectory } of Deno.readDir(dir)) {
    if (["node_modules", "vendor"].includes(file) || file.startsWith(".")) continue;
    const u = new URL(file + (isDirectory ? "/" : ""), dir);
    if (isDirectory) yield* walk(u);
    else if (/\.(m?js|ts|html|json)$/.test(file)) yield u;
  }
}

Deno.test("#4408 推播金鑰只在 line_push.ts 從 Edge 秘密讀，別的後台程式與前端都不碰", async () => {
  const hits: string[] = [];
  for (const root of ["../", "../../../app/ui/", "../../../site_liff/"]) {
    for await (const u of walk(new URL(root, import.meta.url))) {
      if (u.pathname.endsWith("_test.ts")) continue;
      if ((await Deno.readTextFile(u)).includes("ASN_LINE_PUSH_TOKEN")) hits.push(u.pathname.split("/").slice(-2).join("/"));
    }
  }
  assertEquals(hits, ["_shared/line_push.ts"]);
});

Deno.test("客人正停在對話頁看：先等幾秒讓他讀到，再問資料庫要推給誰，不會邊聊邊一直跳提醒", async () => {
  let read = false;
  const waited: number[] = [];
  const asked: boolean[] = [];
  const deps = linePushDeps(envOf(ON), async (fn) => {
    if (fn === "asn_relay_line_push_claim") asked.push(read);
    return { data: { targets: read ? [] : [{ id: 1, to: LA }] }, error: null };
  }, (async () => ok()) as unknown as typeof fetch)!;
  deps.wait = (ms) => {
    waited.push(ms);
    read = true;
    return Promise.resolve();
  };
  assertEquals(await linePushAfterPost(deps, ROOM, 7), 0);
  assertEquals(waited, [LINE_PUSH_READ_WAIT_MS]);
  assertEquals(asked, [true]);
});

Deno.test("群組代號或序號不對：不等、也不問資料庫", async () => {
  let waited = 0;
  const w = world([{ id: 1, to: LA }], [ok]);
  w.deps.wait = () => (waited++, Promise.resolve());
  assertEquals(await linePushAfterPost(w.deps, "../x", 7), 0);
  assertEquals(await linePushAfterPost(w.deps, ROOM, 0), 0);
  assertEquals(waited, 0);
  assertEquals(w.calls, []);
});
