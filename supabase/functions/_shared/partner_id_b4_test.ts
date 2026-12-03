// 看畫面、權限框、等待與交接通知、夥伴頭像收夥伴編號（#2479 B4）：Edge 的格式檢查與轉送。
// 歸屬與名字的判斷在資料庫（supabase/test/term_perm_notice_partner_id_sql.test.mjs）。
import { assertEquals } from "jsr:@std/assert@1";
import { parseCompactNotice } from "./mux_down_notice.ts";
import { parseSetPartnerAvatar } from "./partner_avatar.ts";
import { optionalPartnerId } from "./partners.ts";
import { handlePermReqAction, parseCreate } from "./perm_request.ts";
import { handleTermViewAction } from "./term_view_ctl.ts";
import { parseWaitingNotice } from "./waiting_notice.ts";

const P = "p_00000000000000000001";
const BAD = ["p_1", "P_00000000000000000001", `${P}x`, "p_' or true --", 5, true, {}, []];
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
const H = "a".repeat(64);
const ID = "11111111-2222-3333-4444-555555555555";
const USER = "99999999-2222-3333-4444-555555555555";
const me = { id: "wrk9b2" };

const perm = { prompt_text: "x", complete: true, options: [{ n: 1, label: "Yes" }], hash: H };
const view = { id: ID, to_node: "hom7a1", window_name: "w", d_eph_pub: "a".repeat(43), d_sig: "c".repeat(342), expires_at: "2026-11-05T10:00:00Z" };
const compact = { count: 3, kind: "auto" };

const mk = (reply: Record<string, unknown> = {}) => {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps = {
    rpc: (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return Promise.resolve({ data: reply, error: null }); },
    ring: () => Promise.resolve(),
  };
  return { deps, calls };
};

// 每個解析器：給一個 body，回解析結果（拒收回 null）。nameKey＝那個動作放夥伴名字的欄位
type Parser = { nameKey: string; parse: (extra: Record<string, unknown>) => { partner_id?: string } | null };
const PARSERS: Record<string, Parser> = {
  waiting: { nameKey: "window", parse: (e) => parseWaitingNotice({ kind: "other", window: "w", ...e }) },
  compact: { nameKey: "window", parse: (e) => parseCompactNotice({ ...compact, window: "w", ...e }) },
  perm: { nameKey: "window_name", parse: (e) => parseCreate({ ...perm, window_name: "w", ...e }) },
  avatar: {
    nameKey: "agent",
    parse: (e) => {
      const r = parseSetPartnerAvatar({ agent: "w", avatar: PNG, ...e });
      return r.ok ? r : null;
    },
  },
};

Deno.test("選填的夥伴編號：沒帶、null、空字串當沒帶；格式不對回 false", () => {
  for (const v of [undefined, null, ""]) assertEquals(optionalPartnerId(v), null);
  assertEquals(optionalPartnerId(P), P);
  for (const v of BAD) assertEquals(optionalPartnerId(v), false, JSON.stringify(v));
});

Deno.test("沒帶編號（含 null、空字串）：解析結果沒有 partner_id 這個鍵", () => {
  for (const [label, { parse }] of Object.entries(PARSERS)) {
    for (const e of [{}, { partner_id: null }, { partner_id: "" }]) {
      const r = parse(e);
      assertEquals(r !== null, true, label);
      assertEquals("partner_id" in r!, false, label);
    }
  }
});

Deno.test("帶編號：照收；名字沒帶或不合格也收；編號格式不對整筆拒收、不退回用名字", () => {
  for (const [label, { nameKey, parse }] of Object.entries(PARSERS)) {
    assertEquals(parse({ partner_id: P })?.partner_id, P, label);
    for (const noName of [undefined, "", "x".repeat(200), 5]) {
      assertEquals(parse({ partner_id: P, [nameKey]: noName })?.partner_id, P, `${label} ${String(noName).slice(0, 8)}`);
    }
    for (const v of BAD) assertEquals(parse({ partner_id: v }), null, `${label} ${JSON.stringify(v)}`);
  }
});

Deno.test("沒帶編號時名字照舊必填", () => {
  assertEquals(parseWaitingNotice({ kind: "other" }), null);
  assertEquals(parseCompactNotice(compact), null);
  assertEquals(parseCreate(perm), null);
  assertEquals(parseSetPartnerAvatar({ avatar: PNG }).ok, false);
});

Deno.test("帶編號的等待通知：各種類收的內容照舊", () => {
  const r = parseWaitingNotice({ partner_id: P, kind: "handoff_wait", detail: "25", tool: "3" });
  assertEquals([r?.partner_id, r?.detail, r?.tool], [P, "25", "3"]);
});

Deno.test("權限框建立：有帶才傳 p_partner_id", async () => {
  const withId = mk({ id: ID });
  assertEquals((await handlePermReqAction(withId.deps, me, "perm_req_create", { ...perm, partner_id: P }, null)).status, 200);
  assertEquals(withId.calls[0].fn, "asn_relay_perm_req_create");
  assertEquals(withId.calls[0].args.p_partner_id, P);
  const without = mk({ id: ID });
  await handlePermReqAction(without.deps, me, "perm_req_create", { ...perm, window_name: "w" }, null);
  assertEquals("p_partner_id" in without.calls[0].args, false);
  const bad = mk({ id: ID });
  assertEquals((await handlePermReqAction(bad.deps, me, "perm_req_create", { ...perm, window_name: "w", partner_id: "p_1" }, null)).status, 400);
  assertEquals(bad.calls.length, 0);
});

Deno.test("看畫面發起：帶編號時一起帶 p_scope（沒帶範圍就是 view）；沒帶編號照舊", async () => {
  for (const [scope, want] of [[undefined, "view"], ["view", "view"], ["input", "input"]]) {
    const m = mk({ id: ID, topic: "tv_x", to_pub: "k" });
    assertEquals((await handleTermViewAction(m.deps, me, "term_view_start", { ...view, scope, partner_id: P }, USER)).status, 200);
    assertEquals(m.calls[0].fn, "asn_relay_term_view_start");
    assertEquals([m.calls[0].args.p_partner_id, m.calls[0].args.p_scope], [P, want]);
  }
  const plain = mk({ id: ID });
  await handleTermViewAction(plain.deps, me, "term_view_start", view, USER);
  assertEquals(["p_partner_id" in plain.calls[0].args, "p_scope" in plain.calls[0].args], [false, false]);
});

Deno.test("看畫面發起：視窗名仍必填；編號格式不對、沒簽章都不碰資料庫", async () => {
  const bodies = [{ ...view, window_name: undefined, partner_id: P }, ...BAD.map((v) => ({ ...view, partner_id: v }))];
  for (const b of bodies) {
    const m = mk();
    assertEquals((await handleTermViewAction(m.deps, me, "term_view_start", b, USER)).status, 400, JSON.stringify(b.partner_id));
    assertEquals(m.calls.length, 0);
  }
  const unsigned = mk();
  assertEquals((await handleTermViewAction(unsigned.deps, me, "term_view_start", { ...view, partner_id: P }, null)).status, 403);
  assertEquals(unsigned.calls.length, 0);
});

Deno.test("relay/index.ts：三個動作有帶才傳 p_partner_id，節點仍取自金鑰", () => {
  const src = Deno.readTextFileSync(new URL("../relay/index.ts", import.meta.url)).replace(/\r\n/g, "\n");
  for (const fn of ["asn_relay_set_partner_avatar", "asn_relay_waiting_notice", "asn_relay_compact_notice"]) {
    const line = src.split("\n").find((l) => l.includes(`db.rpc("${fn}"`)) ?? "";
    assertEquals(line.includes("p_node: me.id"), true, fn);
    assertEquals(line.includes("...(p.partner_id ? { p_partner_id: p.partner_id } : {})"), true, fn);
  }
});
