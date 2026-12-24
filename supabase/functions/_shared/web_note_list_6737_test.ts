import { assert, assertEquals } from "jsr:@std/assert@1";
import { ASK_CARDS_DEFAULT } from "./card_quota.ts";
import { type GroupDeps, handleGroupAction } from "./groups.ts";
import { gateWebRequest, WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS, WEB_FORBIDDEN, type WebDeps } from "./web_session.ts";

const WEB = "https://web.example.test";
const USER = "99999999-9999-4999-8999-999999999999";
const SID = "11111111-1111-4111-8111-111111111111";
const TOKEN = "a.b.c-token-with-enough-length-0123456789";
const NODE = { id: "nweb0001", bell_topic: "relay-bell-w1", role: "member", tenant_id: "aaaaaaaa-0000-4000-8000-000000000001" };
const ROW = {
  key: "x:0b9c4a52-6d3e-4f8a-9b1c-2e7d5f6a8c90", name: "小美", invited_by_me: false, perm: null, ai_note: null,
  cards: [{ ai: "wrk9b2~p01", name: "p01", partner_id: "p_11111111111111111111", ask: null, exec: 2 }],
};

function gateDeps(): { deps: WebDeps; touched: Record<string, unknown>[] } {
  const touched: Record<string, unknown>[] = [];
  const deps: WebDeps = {
    origins: [WEB],
    dropLinks: () => Promise.resolve(),
    verifyJwt: (t) => Promise.resolve(t === TOKEN ? { id: USER, email: null, name: null, sessionId: SID } : null),
    sha256Hex: (s) => Promise.resolve("h(" + s + ")"),
    rpc: (fn, args) => {
      if (fn === "asn_relay_web_touch") touched.push(args);
      return Promise.resolve({ data: { node: NODE, created: false }, error: null });
    },
  };
  return { deps, touched };
}

const webGate = (action: string, deps: WebDeps) =>
  gateWebRequest(deps, { action, origin: WEB, hasKey: false, device: "d".repeat(32), userHeader: "Bearer " + TOKEN, userAgent: "Mozilla/5.0 Chrome/130" });

Deno.test("#6737 網頁路線打 group_note_list：閘道放行、建立登入記錄，接著用網頁節點與本人打讀取函式，回應原樣帶回、不多帶帳號編號", async () => {
  const g = gateDeps();
  const gate = await webGate("group_note_list", g.deps);
  assertEquals(gate.kind, "web");
  assertEquals(g.touched[0].p_create, true);
  if (gate.kind !== "web") return;
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const r = await handleGroupAction({
    rpc: (fn, args) => {
      calls.push({ fn, args });
      return Promise.resolve({ data: { notes: [ROW] }, error: null });
    },
    ring: () => Promise.resolve(),
    signedUser: () => Promise.resolve(USER),
    sha256Hex: () => Promise.resolve("0".repeat(64)),
    newCode: () => "abcdefghijklmnopqrstuvwx",
    web: true,
  } as GroupDeps, gate.me, "group_note_list", { room: "g1" });
  assertEquals(r.status, 200);
  assertEquals(calls, [{ fn: "asn_relay_group_note_list", args: { p_user: USER, p_node: NODE.id, p_room: "g1" } }]);
  assertEquals(r.body, { notes: [{ ...ROW, cards: [{ ...ROW.cards[0], ask: ASK_CARDS_DEFAULT, exec: 2 }] }] });
  assert(!JSON.stringify(r.body).includes(USER) && !JSON.stringify(r.body).includes(NODE.tenant_id) && !JSON.stringify(r.body).includes("~u:"));
});

Deno.test("#6737 group_note_list 在放行清單、不在禁止清單、級別 A；拿掉放行就回 403 且不建立登入記錄", async () => {
  assert(WEB_ALLOWED_ACTIONS.has("group_note_list"));
  assert(!WEB_DENIED_ACTIONS.has("group_note_list"));
  assertEquals((Object.keys(WEB_ACTION_LEVELS) as (keyof typeof WEB_ACTION_LEVELS)[]).filter((k) => WEB_ACTION_LEVELS[k].includes("group_note_list")), ["A"]);
  const g = gateDeps();
  const denied = await webGate("group_upgrade", g.deps);
  assertEquals(denied.kind === "reply" ? [denied.status, denied.body.error] : denied.kind, [403, WEB_FORBIDDEN]);
  assertEquals(g.touched[0].p_create, false);
});
