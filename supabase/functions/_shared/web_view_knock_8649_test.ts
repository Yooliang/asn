import { assertEquals } from "jsr:@std/assert@1";
import type { AuthUser } from "./account.ts";
import { handleTermViewAction, knockViewTargets, type TermViewDeps, VIEW_KNOCK } from "./term_view_ctl.ts";
import { gateWebRequest, handleDeviceWebAction, handleWebAction, type WebDeps, type WebRequestInfo } from "./web_session.ts";
import { handleDeviceWebPin } from "./web_pin.ts";

const WEB = "https://web.example.test";
const USER = "99999999-9999-4999-8999-999999999999";
const SID = "11111111-1111-4111-8111-111111111111";
const TOKEN = "a.b.c-token-with-enough-length-0123456789";
const NODE = { id: "w1", bell_topic: "relay-bell-w1", role: "member", tenant_id: "t-1" };
const user: AuthUser = { id: USER, email: null, name: null, sessionId: SID };
const who = { user, sessionId: SID, me: { id: "w1" } };

type Rang = [string, Record<string, unknown> | undefined, unknown];

function ringer() {
  const rang: Rang[] = [];
  return { rang, ring: (t: string, p?: Record<string, unknown>, ref?: unknown) => { rang.push([t, p, ref]); return Promise.resolve(); } };
}

const rpcOf = (data: unknown) => (_fn: string, _args: Record<string, unknown>) => Promise.resolve({ data, error: null });

Deno.test("#8649 敲被看的電腦：每台一次，走看畫面請求同一個常駐連線指令，沒有就不敲", async () => {
  const { rang, ring } = ringer();
  await knockViewTargets(ring, ["bell-pc1", "bell-pc9", "bell-pc1", ""]);
  assertEquals(rang, [["bell-pc1", {}, { cmd: "view_req" }], ["bell-pc9", {}, { cmd: "view_req" }]]);
  assertEquals(VIEW_KNOCK, { cmd: "view_req" });
  const none = ringer();
  await knockViewTargets(none.ring, []);
  assertEquals(none.rang, []);
});

Deno.test("#8649 發起看畫面敲被看那台，跟結束時用同一個出口（內容與對象不變）", async () => {
  const { rang, ring } = ringer();
  const rpc: TermViewDeps["rpc"] = (fn) => Promise.resolve({ data: (fn === "asn_relay_term_view_start" ? { id: "x", topic: "tv_1", bell_topic: "bell-pc1", to_pub: "p".repeat(43) } : false) as never, error: null });
  const r = await handleTermViewAction({ rpc, ring }, { id: "w1" }, "term_view_start", {
    id: "00000000-0000-4000-9000-000000000001", to_node: "pc1", window_name: "小乙", d_eph_pub: "d".repeat(43), d_sig: "e".repeat(86), expires_at: new Date(Date.now() + 60_000).toISOString(),
  }, USER);
  assertEquals(r.status, 200);
  assertEquals(rang, [["bell-pc1", {}, { cmd: "view_req" }]]);
});

function gateDeps(touch: unknown) {
  const knocked: string[][] = [];
  const dropped: unknown[] = [];
  const deps: WebDeps = {
    origins: [WEB],
    verifyJwt: () => Promise.resolve(user),
    sha256Hex: (s) => Promise.resolve("h(" + s + ")"),
    rpc: rpcOf(touch),
    dropLinks: (tenant, nodes) => { dropped.push([tenant, nodes]); return Promise.resolve(); },
    knockViews: (topics) => { knocked.push(topics); return Promise.resolve(); },
  };
  return { deps, knocked, dropped };
}

const req = (action = "list"): WebRequestInfo => ({ action, origin: WEB, hasKey: false, device: "d".repeat(32), userHeader: "Bearer " + TOKEN, userAgent: "Mozilla/5.0 Chrome/130" });

Deno.test("#8649 驗收三：閘道發現登入失效（閒置、滿期、被取代、有 PIN 閒置鎖住），照後台給的對象敲被看的電腦；沒給就不敲", async () => {
  for (const touch of [
    { error: "signed_out", ended: { tenant: "t-1", nodes: ["w1"], view_topics: ["bell-pc1", 7, "bell-pc9"] } },
    { node: NODE, created: false, pin: "enter", ended: { tenant: "t-1", nodes: ["w1"], view_topics: ["bell-pc1", "bell-pc9"] } },
  ]) {
    const g = gateDeps(touch);
    await gateWebRequest({ ...g.deps, pin: true }, req());
    assertEquals(g.knocked, [["bell-pc1", "bell-pc9"]]);
    assertEquals(g.dropped, [["t-1", ["w1"]]], "網頁的連線照舊關掉");
  }
  for (const touch of [{ error: "signed_out", ended: { tenant: "t-1", nodes: ["w1"] } }, { node: NODE, created: false }, { error: "signed_out", ended: { tenant: "t-1", nodes: [], view_topics: ["bell-pc1"] } }]) {
    const g = gateDeps(touch);
    await gateWebRequest(g.deps, req());
    assertEquals(g.knocked, [], JSON.stringify(touch));
  }
});

Deno.test("#8649 驗收三：網頁登出、登出全部、按鎖住，回覆帶要敲的被看電腦；後台沒給就不帶（原本的回覆不變）", async () => {
  const logout = { count: 1, bell_topics: ["relay-bell-w1"], nodes: ["w1"], view_topics: ["bell-pc1"] };
  const { view_topics: _v, ...plain } = logout;
  for (const action of ["web_logout", "web_logout_all"]) {
    const r = await handleWebAction({ rpc: rpcOf(logout) }, action, who);
    assertEquals(r?.viewTopics, ["bell-pc1"], action);
    const p = await handleWebAction({ rpc: rpcOf(plain) }, action, who);
    assertEquals(p && "viewTopics" in p, false, action);
  }
  const node = await handleWebAction({ rpc: rpcOf(logout) }, "web_logout_node", who, () => Promise.resolve({ node: "w2" }));
  assertEquals(node?.viewTopics, ["bell-pc1"]);
  const lock = await handleWebAction({ rpc: rpcOf({ ok: true, nodes: ["w1"], view_topics: ["bell-pc1", null], pin: "enter" }), pin: true }, "web_lock", who);
  assertEquals([lock?.status, lock?.viewTopics, lock?.dropLink], [200, ["bell-pc1"], { nodes: ["w1"] }]);
  const quiet = await handleWebAction({ rpc: rpcOf({ ok: true, nodes: ["w1"], pin: "enter" }), pin: true }, "web_lock", who);
  assertEquals(quiet && "viewTopics" in quiet, false);
});

Deno.test("#8649 驗收三：設備頁登出網頁、設 PIN 鎖住全部，回覆帶要敲的被看電腦", async () => {
  const deps = (data: unknown) => ({ rpc: rpcOf(data), verifyJwt: () => Promise.resolve(user), pin: true });
  const data = { count: 2, bell_topics: [], nodes: ["w1", "w2"], view_topics: ["bell-pc1", "bell-pc9"] };
  for (const [action, body] of [["device_web_logout", { node: "w1" }], ["device_web_logout_all", {}]] as const) {
    const r = await handleDeviceWebAction(deps(data), { id: "pc9" }, action, "Bearer " + TOKEN, body);
    assertEquals(r.viewTopics, ["bell-pc1", "bell-pc9"], action);
  }
  const pin = await handleDeviceWebPin(rpcOf({ ok: true, nodes: ["w1"], view_topics: ["bell-pc1"] }), "pc9", USER, { pin: "135792" });
  assertEquals(pin.viewTopics, ["bell-pc1"]);
});

Deno.test("#8649 接線：閘道、網頁動作、設備頁動作三處都經同一個出口敲被看的電腦，接在關網頁連線之後", () => {
  const src = Deno.readTextFileSync(new URL("../relay/index.ts", import.meta.url)).replace(/\r\n/g, "\n");
  const deps = src.split("const webDeps: WebDeps = {")[1].split("\n};")[0];
  assertEquals(deps.includes("knockViews: (topics) => knockViewTargets(ring, topics),"), true);
  assertEquals(src.includes("      if (w.dropLink) await dropWebLink(web.me.tenant_id, w.dropLink);\n      await knockViewTargets(ring, w.viewTopics ?? []);\n"), true);
  assertEquals(src.includes("    if (r.dropLink) await dropWebLink(me.tenant_id, r.dropLink);\n    await knockViewTargets(ring, r.viewTopics ?? []);\n"), true);
  assertEquals((src.match(/cmd: "view_req"/g) ?? []).length, 0, "不另寫一份指令");
  const ctl = Deno.readTextFileSync(new URL("./term_view_ctl.ts", import.meta.url));
  assertEquals((ctl.match(/"view_req"/g) ?? []).length, 1, "看畫面的常駐連線指令只寫在一處");
});
