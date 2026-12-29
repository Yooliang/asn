import { assert, assertEquals } from "jsr:@std/assert@1";
import { ACCOUNT_ACTIONS, type AccountDeps, handleAccountAction } from "./account.ts";
import { parseAsnPresence, parseNodeCaps } from "./asn_presence.ts";
import { WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

const UID = "3f2b7c1e-9a41-4c1b-8d52-0a6f6c7e1b10";
const JWT = "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlLXNpZ25hdHVyZQ";
const bearer = `Bearer ${JWT}`;
const SIG = "C".repeat(86);
const PUB = "T".repeat(43);

type Call = { fn: string; args: Record<string, unknown> };

function fake(reply: (fn: string) => unknown = () => ({})) {
  const calls: Call[] = [];
  const deps: AccountDeps = {
    verifyJwt: async (t) => (t === JWT ? { id: UID, email: null, name: null } : null),
    rpc: async (fn, args) => { calls.push({ fn, args }); return { data: reply(fn), error: null }; },
    sha256Hex: async (s) => s,
    newSecrets: () => ({ key: "k", bellTopic: "t" }),
  };
  return { deps, calls };
}

const phone = (o: Record<string, unknown> = {}) => ({ node: "NEWPC", kind: "claude", mode: "relogin_phone", payload: '{"v":"asn-device-login-req-v2"}', sig: SIG, p_node: "PHONE", ...o });

Deno.test("node_setup_request：新模式只對 claude、三個簽章欄都要有；通過時多帶 p_mode，舊模式的呼叫形狀不變", async () => {
  const f = fake(() => ({ ok: true, already: false, state: "pending" }));
  const r = await handleAccountAction(f.deps, "node_setup_request", bearer, null, phone());
  assertEquals(r, { status: 200, body: { ok: true, already: false, state: "pending" }, asked: "NEWPC" });
  assertEquals(f.calls[0].args, { p_user: UID, p_node: "NEWPC", p_kind: "claude", p_payload: '{"v":"asn-device-login-req-v2"}', p_sig: SIG, p_p_node: "PHONE", p_mode: "relogin_phone" });
  for (const bad of [phone({ payload: undefined }), phone({ sig: undefined }), phone({ p_node: undefined }), phone({ kind: "codex" }), phone({ kind: "agy" }), phone({ mode: "RELOGIN_PHONE" }), phone({ mode: "relogin_phone2" })]) {
    const g = fake();
    assertEquals((await handleAccountAction(g.deps, "node_setup_request", bearer, null, bad)).status, 400, JSON.stringify(bad).slice(0, 80));
    assertEquals(g.calls.length, 0);
  }
  const old = fake(() => ({ ok: true }));
  await handleAccountAction(old.deps, "node_setup_request", bearer, null, { node: "NEWPC", mode: "install" });
  assertEquals(old.calls[0].args, { p_user: UID, p_node: "NEWPC" });
  const rl = fake(() => ({ ok: true }));
  await handleAccountAction(rl.deps, "node_setup_request", bearer, null, { node: "NEWPC", mode: "relogin" });
  assertEquals(rl.calls[0].args, { p_user: UID, p_node: "NEWPC", p_mode: "relogin" });
});

Deno.test("node_setup_request：進行中的回應帶新模式；不認得的模式不轉出", async () => {
  const a = fake(() => ({ ok: true, already: true, state: "taken", kind: "claude", mode: "relogin_phone" }));
  assertEquals((await handleAccountAction(a.deps, "node_setup_request", bearer, null, phone())).body, { ok: true, already: true, state: "taken", kind: "claude", mode: "relogin_phone" });
  const b = fake(() => ({ ok: true, already: true, state: "taken", kind: "claude", mode: "other" }));
  assertEquals((await handleAccountAction(b.deps, "node_setup_request", bearer, null, phone())).body, { ok: true, already: true, state: "taken", kind: "claude" });
  const c = fake(() => ({ error: "asn_outdated" }));
  assertEquals((await handleAccountAction(c.deps, "node_setup_request", bearer, null, phone())).status, 409);
});

Deno.test("node_device_key：只用登入憑證的本人；別人 403、沒金鑰 404、格式錯 400、沒憑證 401；只轉出公鑰", async () => {
  const f = fake(() => ({ sign_pub: PUB, platform: "linux" }));
  const r = await handleAccountAction(f.deps, "node_device_key", bearer, null, { node: "NEWPC", p_user: "evil", user: "evil" });
  assertEquals(r, { status: 200, body: { sign_pub: PUB, signed: false } });
  assertEquals(f.calls, [{ fn: "asn_device_key_get", args: { p_user: UID, p_node: "NEWPC" } }]);
  const s = await handleAccountAction(fake(() => ({ sign_pub: PUB, signed: true })).deps, "node_device_key", bearer, null, { node: "NEWPC" });
  assertEquals(s.body, { sign_pub: PUB, signed: true });
  assertEquals((await handleAccountAction(fake(() => ({ error: "forbidden" })).deps, "node_device_key", bearer, null, { node: "NEWPC" })).status, 403);
  assertEquals((await handleAccountAction(fake(() => ({ error: "no_key" })).deps, "node_device_key", bearer, null, { node: "NEWPC" })).status, 404);
  assertEquals((await handleAccountAction(fake(() => ({ sign_pub: "bad" })).deps, "node_device_key", bearer, null, { node: "NEWPC" })).status, 404);
  for (const bad of [null, {}, { node: 5 }, { node: "a b" }, { node: "" }]) {
    const g = fake();
    assertEquals((await handleAccountAction(g.deps, "node_device_key", bearer, null, bad)).status, 400, JSON.stringify(bad));
    assertEquals(g.calls.length, 0);
  }
  const h = fake();
  assertEquals((await handleAccountAction(h.deps, "node_device_key", null, null, { node: "NEWPC" })).status, 401);
  assertEquals(h.calls.length, 0);
  const e: AccountDeps = { ...fake().deps, rpc: async () => ({ data: null, error: new Error("boom secret") }) };
  const x = await handleAccountAction(e, "node_device_key", bearer, null, { node: "NEWPC" });
  assertEquals(x, { status: 500, body: { error: "internal" } });
});

Deno.test("node_device_key：登記成帳號動作、網頁禁止、不在放行清單", () => {
  assert(ACCOUNT_ACTIONS.has("node_device_key"));
  assert(WEB_DENIED_ACTIONS.has("node_device_key"));
  assert(!WEB_ALLOWED_ACTIONS.has("node_device_key"));
});

Deno.test("parseAsnPresence：能力只收白名單鍵與 1 到 99 的整數；其餘丟掉、不拒絕整筆；沒帶就沒有這個欄位", () => {
  const ok = { window_name: "H-ASN", version: "0.3.0", status: "online" };
  assertEquals(parseAsnPresence({ ...ok, caps: { login_phone: 1 } })?.caps, { login_phone: 1 });
  assertEquals(parseAsnPresence({ ...ok, caps: { login_phone: 99, other: 3 } })?.caps, { login_phone: 99 });
  for (const bad of [{ login_phone: 0 }, { login_phone: 100 }, { login_phone: 1.5 }, { login_phone: "1" }, { login_phone: true }, { other: 1 }, {}, [1], "x", 5, null]) {
    const r = parseAsnPresence({ ...ok, caps: bad });
    assert(r !== null, JSON.stringify(bad));
    assertEquals("caps" in r!, false, JSON.stringify(bad));
  }
  assertEquals("caps" in parseAsnPresence(ok)!, false);
  assertEquals(parseNodeCaps({ login_phone: 2 }), { login_phone: 2 });
});

Deno.test("relay/index.ts：能力在平台之後、取走請求之前寫入，只在不是 offline 時寫，失敗只記 log；新模式轉給節點", async () => {
  const src = (await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url))).replace(/\r\n/g, "\n");
  const platform = src.indexOf('asn_relay_set_node_platform", { p_node: me.id');
  const caps = src.indexOf('asn_relay_set_node_caps", { p_node: me.id, p_caps: p.caps }');
  const poll = src.indexOf('asn_relay_setup_poll"');
  assert(platform > 0 && caps > platform && poll > caps);
  assert(src.slice(caps - 80, caps).includes('p.caps && p.status !== "offline"'));
  assert(src.slice(caps, caps + 200).includes('console.warn("set_node_caps"'));
  assert(src.includes('if (s.data.mode === "relogin" || s.data.mode === "relogin_phone" || s.data.mode === "login_window") setup.setup_mode = s.data.mode;'));
});
