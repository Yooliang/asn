import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { gateWebRequest, handleDeviceWebAction, handleWebAction, registerWebLogin, type WebDeps, type WebRequestInfo } from "./web_session.ts";
import { pinHash, WEB_PIN_DIGITS, weakPin, webPinOn } from "./web_pin.ts";

const USER = "3f2b7c1e-9a41-4c1b-8d52-0a6f6c7e1b10";
const SID = "9b1f3c52-6f0a-4f5e-8a3b-2d7c1e4a5b60";
const WEB = "https://web.example";
const TOKEN = "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlLXNpZ25hdHVyZQ";
const NODE = { id: "web1", bell_topic: "bell", role: "member", tenant_id: "t" };
const NOTICE = { notify: "sent", bell_topics: ["b1"], mail_id: "m1" };

type Call = { fn: string; args: Record<string, unknown> };
function fake(o: { touch?: unknown; answer?: unknown; pin?: boolean } = {}) {
  const calls: Call[] = [];
  const deps: WebDeps = {
    origins: [WEB],
    pin: o.pin ?? true,
    verifyJwt: (t) => Promise.resolve(t === TOKEN ? { id: USER, email: null, name: null, sessionId: SID } : null),
    sha256Hex: (s) => Promise.resolve("h(" + s + ")"),
    rpc: (fn, args) => {
      calls.push({ fn, args });
      return Promise.resolve({ data: fn === "asn_relay_web_touch" ? { node: NODE, created: false, ...(o.touch as object ?? {}) } : o.answer ?? { ok: true }, error: null });
    },
  };
  return { deps, calls };
}
const req = (action: string): WebRequestInfo => ({ action, origin: WEB, hasKey: false, device: "a".repeat(32), userHeader: "Bearer " + TOKEN, userAgent: null });
const who = { user: { id: USER, email: null, name: null, sessionId: SID }, sessionId: SID, me: { id: "web1" } };
const act = (deps: WebDeps, action: string, body: unknown) => handleWebAction(deps, action, who, () => Promise.resolve(body));

Deno.test("要 PIN 的登入：讀和寫的動作都回 403 web_pin，說是要建立、輸入還是要等；PIN 自己的動作和登出放行", async () => {
  for (const pin of ["create", "enter", "wait"]) {
    const f = fake({ touch: { pin, ...(pin === "wait" ? { seconds: 90 } : {}) } });
    for (const a of ["whoami", "inbox", "chat_history", "send", "web_sessions_list", "web_logout_all", "term_view_start"]) {
      const g = await gateWebRequest(f.deps, req(a));
      assertEquals(g, { kind: "reply", status: 403, body: { error: "web_pin", pin, digits: WEB_PIN_DIGITS, ...(pin === "wait" ? { seconds: 90 } : {}) } }, a);
    }
    for (const a of ["web_pin_set", "web_pin_open", "web_lock", "web_logout"]) assertEquals((await gateWebRequest(f.deps, req(a))).kind, "web", a);
    assertEquals(f.calls[0].args.p_pin, true);
  }
});

Deno.test("沒打開時：不帶新參數、不擋任何動作，PIN 的動作回 403 web_forbidden", async () => {
  const f = fake({ pin: false, touch: { pin: "enter" } });
  assertEquals((await gateWebRequest(f.deps, req("inbox"))).kind, "web");
  assert(!("p_pin" in f.calls[0].args));
  for (const a of ["web_pin_set", "web_pin_open", "web_lock"]) {
    assertEquals(await gateWebRequest(f.deps, req(a)), { kind: "reply", status: 403, body: { error: "web_forbidden" } });
  }
  for (const [v, on] of [["1", true], [" 1 ", true], ["0", false], ["", false], [undefined, false], ["true", false]] as const) assertEquals(webPinOn(() => v), on);
});

Deno.test("新的瀏覽器第一次登入就要 PIN：照樣回 web_pin，也把登入通知交出來", async () => {
  const g = await gateWebRequest(fake({ touch: { pin: "enter", created: true, first: true, notice: NOTICE } }).deps, req("whoami"));
  assert(g.kind === "reply" && g.status === 403);
  assertEquals(g.first, { me: NODE, notice: NOTICE });
});

Deno.test("從 LINE 進來的登記不帶 PIN", async () => {
  const f = fake({ pin: false });
  const g = await registerWebLogin({ ...f.deps, pin: undefined }, { origin: WEB, device: "a".repeat(32), userAgent: null, token: TOKEN });
  assertEquals(g.kind, "web");
  assert(!("p_pin" in f.calls[0].args));
});

Deno.test("建立與輸入：送進資料庫的是雜湊，不是 PIN；同一個 PIN 換一個帳號，雜湊不同", async () => {
  const f = fake();
  assertEquals((await act(f.deps, "web_pin_set", { pin: "482913" }))?.status, 200);
  assertEquals((await act(f.deps, "web_pin_open", { pin: "482913" }))?.status, 200);
  const h = await pinHash(USER, "482913");
  assertEquals(f.calls.map((c) => c.args), [
    { p_user: USER, p_session: SID, p_op: "set", p_hash: h, p_old: null },
    { p_user: USER, p_session: SID, p_op: "open", p_hash: h },
  ]);
  assert(/^[0-9a-f]{64}$/.test(h) && !JSON.stringify(f.calls).includes("482913"));
  assertNotEquals(h, await pinHash(SID, "482913"));
});

Deno.test("格式不對 400、太好猜 400，都不打資料庫；輸入時不挑好不好猜", async () => {
  const f = fake();
  for (const pin of ["12345", "1234567", "12a456", 482913, null, "", " 482913", "４８２９１３"]) assertEquals((await act(f.deps, "web_pin_set", { pin }))?.body.error, "bad_request");
  assertEquals((await act(f.deps, "web_pin_set", { pin: "482913", old: "1" }))?.body.error, "bad_request");
  assertEquals((await act(f.deps, "web_pin_set", null))?.status, 400);
  for (const pin of ["000000", "999999", "123456", "654321", "456789"]) assertEquals((await act(f.deps, "web_pin_set", { pin }))?.body.error, "pin_weak", pin);
  assertEquals(f.calls.length, 0);
  for (const pin of ["121212", "135791", "112233", "482913"]) assertEquals(weakPin(pin), false, pin);
  assertEquals((await act(f.deps, "web_pin_open", { pin: "123456" }))?.status, 200);
});

Deno.test("資料庫的回答照實轉出去：錯了剩幾次、要等幾秒、已經有 PIN", async () => {
  const cases: [Record<string, unknown>, number, Record<string, unknown>][] = [
    [{ error: "pin_wrong", left: 3 }, 403, { error: "pin_wrong", left: 3 }],
    [{ error: "pin_wait", seconds: 900 }, 429, { error: "pin_wait", seconds: 900 }],
    [{ error: "pin_exists" }, 409, { error: "pin_exists" }],
    [{ error: "no_pin" }, 409, { error: "no_pin" }],
    [{ error: "怪東西" }, 500, { error: "internal" }],
  ];
  for (const [answer, status, body] of cases) {
    const r = await act(fake({ answer }).deps, "web_pin_open", { pin: "482913" });
    assertEquals([r?.status, r?.body], [status, body]);
  }
  assertEquals((await act(fake({ answer: { ok: true, pin: "wait", seconds: 60 } }).deps, "web_lock", null))?.body, { ok: true, pin: "wait", digits: WEB_PIN_DIGITS, seconds: 60 });
  assertEquals((await act(fake().deps, "web_lock", null))?.body, { ok: true });
  assertEquals((await act(fake({ answer: { ok: true, nodes: ["w1", 2] } }).deps, "web_lock", null))?.dropLink, { nodes: ["w1"] });
  assertEquals((await act(fake({ answer: { ok: true, nodes: [] } }).deps, "web_lock", null))?.dropLink, undefined);
});

Deno.test("忘記 PIN：重新登入後帶 forgot 設新的，不能同時帶舊的；太好猜照擋；登入太久回 409；重設的通知交出來、不寫進回應", async () => {
  const f = fake({ answer: { ok: true, nodes: ["w2"], notice: NOTICE } });
  const r = await act(f.deps, "web_pin_set", { pin: "482913", forgot: true });
  assertEquals(r, { status: 200, body: { ok: true }, bellTopics: [], dropLink: { nodes: ["w2"] }, notice: NOTICE });
  assertEquals(f.calls[0].args, { p_user: USER, p_session: SID, p_op: "forgot", p_hash: await pinHash(USER, "482913") });
  assertEquals((await act(f.deps, "web_pin_set", { pin: "482913", old: "111222", forgot: true }))?.body.error, "bad_request");
  assertEquals((await act(f.deps, "web_pin_set", { pin: "123456", forgot: true }))?.body.error, "pin_weak");
  assertEquals(f.calls.length, 1);
  await act(f.deps, "web_pin_set", { pin: "482913", forgot: "1" });
  assertEquals(f.calls[1].args.p_op, "set");
  const stale = await act(fake({ answer: { error: "pin_stale" } }).deps, "web_pin_set", { pin: "482913", forgot: true });
  assertEquals([stale?.status, stale?.body], [409, { error: "pin_stale" }]);
  assertEquals((await act(fake().deps, "web_pin_set", { pin: "482913" }))?.notice, undefined);
});

Deno.test("網頁自己的登入清單也說有沒有 PIN 可改；沒打開就跟原本一樣", async () => {
  assertEquals((await act(fake({ answer: [] }).deps, "web_sessions_list", null))?.body, { sessions: [], pin: true });
  assertEquals((await act(fake({ pin: false, answer: [] }).deps, "web_sessions_list", null))?.body, { sessions: [] });
});

Deno.test("設備頁：清單說有沒有 PIN 可設；本人簽章才能設新的；沒打開就不收", async () => {
  const f = fake({ answer: { sessions: [] } });
  const dev = (deps: WebDeps, action: string, body: unknown, sign: string | null = "Bearer " + TOKEN) => handleDeviceWebAction(deps, { id: "npc1" }, action, sign, body);
  assertEquals((await dev(f.deps, "device_web_sessions", null)).body, { sessions: [], pin: true });
  assertEquals((await dev(fake({ pin: false, answer: { sessions: [] } }).deps, "device_web_sessions", null)).body, { sessions: [] });
  const g = fake();
  assertEquals((await dev(g.deps, "device_web_pin_set", { pin: "482913" })).status, 200);
  assertEquals(g.calls, [{ fn: "asn_relay_device_web_pin_set", args: { p_user: USER, p_actor: "npc1", p_hash: await pinHash(USER, "482913") } }]);
  assertEquals((await dev(g.deps, "device_web_pin_set", { pin: "482913" }, null)).status, 401);
  assertEquals((await dev(g.deps, "device_web_pin_set", { pin: "111111" })).body.error, "pin_weak");
  assertEquals((await dev(g.deps, "device_web_pin_set", {})).status, 400);
  const free = await dev(fake({ answer: { error: "pin_free" } }).deps, "device_web_pin_set", { pin: "482913" });
  assertEquals([free.status, free.body.error, free.body.message], [409, "pin_free", "用 LINE 登入的帳號不用設 PIN。"]);
  assertEquals((await dev(fake({ pin: false }).deps, "device_web_pin_set", { pin: "482913" })).status, 400);
});
