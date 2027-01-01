import { assert, assertEquals } from "jsr:@std/assert@1";
import { handleLiffInvitePreview, LIFF_PREVIEW_ACTION, LIFF_PREVIEW_IP_MAX_PER_HOUR, type LiffPreviewDeps } from "./liff_invite_preview.ts";
import { WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

const LIFF = "https://liff.example.com";
const ENV: Record<string, string> = { ASN_LIFF_ORIGINS: LIFF, ASN_LINE_LOGIN_CHANNEL_ID: "1234567890" };
const CODE = "abcdefghijklmnop0123456789_-ABCD";

function rig(o: { env?: Record<string, string>; peek?: unknown; peekError?: boolean; hit?: unknown } = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const logs: string[] = [];
  const deps: LiffPreviewDeps = {
    env: (k) => (o.env ?? ENV)[k],
    rpc: (fn, args) => {
      calls.push({ fn, args });
      if (fn === "asn_relay_line_login_hit") return Promise.resolve({ data: o.hit ?? { ok: true }, error: null });
      if (fn === "asn_relay_group_invite_peek") return Promise.resolve(o.peekError ? { data: null, error: { code: "XX000", message: "SECRET" } } : { data: o.peek ?? { valid: false }, error: null });
      return Promise.resolve({ data: null, error: null });
    },
    sha256Hex: (s) => Promise.resolve("h(" + s + ")"),
  };
  const orig = console.error;
  console.error = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  return { deps, calls, logs, done: () => { console.error = orig; } };
}
const req = (extra: Partial<{ origin: string | null; body: unknown }> = {}) => ({ origin: LIFF, ip: "1.2.3.4", body: { code: CODE }, ...extra });

Deno.test("#4409 不需登入看邀請：有效的只回是否有效、邀請人顯示名、群組名三樣，資料庫多給的成員、代號、期限一律不帶出去", async () => {
  const r = rig({ peek: { valid: true, inviter_name: "阿明", room_name: "案子", room_id: "r-secret", members: ["阿華"], code_hash: "x", expires_at: "2026-12-25", kind: "room" } });
  const out = await handleLiffInvitePreview(r.deps, req());
  r.done();
  assertEquals(out, { status: 200, body: { valid: true, inviter_name: "阿明", room_name: "案子" } });
  const peek = r.calls.find((c) => c.fn === "asn_relay_group_invite_peek");
  assertEquals(peek?.args, { p_code_hash: "h(" + CODE + ")" });
});

Deno.test("#4409 不需登入看邀請：無效（沒這個碼、用過、過期、撤銷都由資料庫回 valid=false）只回 valid=false，不分原因", async () => {
  const r = rig({ peek: { valid: false, reason: "invite_used" } });
  const out = await handleLiffInvitePreview(r.deps, req());
  r.done();
  assertEquals(out, { status: 200, body: { valid: false } });
});

Deno.test("#8459 不需登入看邀請：群組結束了、滿了說得出是哪一種", async () => {
  for (const reason of ["room_closed", "member_limit"]) {
    const r = rig({ peek: { valid: false, reason, room_name: "案子" } });
    const out = await handleLiffInvitePreview(r.deps, req());
    r.done();
    assertEquals(out, { status: 200, body: { valid: false, reason } });
  }
});

Deno.test("#4409 不需登入看邀請：對話邀請沒有群組名回 null；名字不是字串也回 null", async () => {
  const r = rig({ peek: { valid: true, inviter_name: 5, room_name: null } });
  const out = await handleLiffInvitePreview(r.deps, req());
  r.done();
  assertEquals(out.body, { valid: true, inviter_name: null, room_name: null });
});

Deno.test("#4409 不需登入看邀請：只收 LIFF 來源；沒設 LIFF 環境變數一律 403；碼格式不對 400；都不打資料庫", async () => {
  for (const [env, origin] of [[ENV, null], [ENV, "https://web.example.com"], [ENV, "https://liff.example.com.evil.test"], [{}, LIFF], [{ ASN_LIFF_ORIGINS: LIFF }, LIFF]] as const) {
    const r = rig({ env });
    const out = await handleLiffInvitePreview(r.deps, req({ origin }));
    r.done();
    assertEquals([out.status, r.calls.length], [403, 0], String(origin));
  }
  for (const body of [null, {}, { code: 5 }, { code: "short" }, { code: "a b".repeat(8) }, { code: "x".repeat(65) }]) {
    const r = rig();
    const out = await handleLiffInvitePreview(r.deps, req({ body }));
    r.done();
    assertEquals([out.status, out.body, r.calls.length], [400, { error: "bad_request" }, 0], JSON.stringify(body));
  }
});

Deno.test("#4409 不需登入看邀請：每個來源一小時有上限，算在 LINE 登入的限流表但用另一個鍵；超過回 429 且不查邀請", async () => {
  const r = rig({ hit: { error: "rate_limited" } });
  const out = await handleLiffInvitePreview(r.deps, req());
  r.done();
  assertEquals([out.status, out.body], [429, { error: "rate_limited" }]);
  assertEquals(r.calls.map((c) => c.fn), ["asn_relay_line_login_hit"]);
  assertEquals(r.calls[0].args, { p_ip_hash: "h(liff-preview-ip:1.2.3.4)", p_line_hash: null, p_ip_max: LIFF_PREVIEW_IP_MAX_PER_HOUR, p_line_max: 1 });
});

Deno.test("#4409 不需登入看邀請：資料庫出錯或回奇怪的形狀回固定 500，記錄只有函式名、沒有碼與錯誤內容", async () => {
  for (const o of [{ peekError: true }, { peek: { inviter_name: "阿明" } }, { hit: { what: 1 } }]) {
    const r = rig(o);
    const out = await handleLiffInvitePreview(r.deps, req());
    r.done();
    assertEquals([out.status, out.body], [500, { error: "internal" }], JSON.stringify(o));
    for (const l of r.logs) assert(!l.includes(CODE) && !l.includes("SECRET"), l);
  }
});

Deno.test("#4409 liff_invite_preview 明列進網頁禁止清單（D 級）、在網頁閘道之前處理", () => {
  assertEquals(LIFF_PREVIEW_ACTION, "liff_invite_preview");
  assert(WEB_DENIED_ACTIONS.has(LIFF_PREVIEW_ACTION) && !WEB_ALLOWED_ACTIONS.has(LIFF_PREVIEW_ACTION));
  assert(WEB_ACTION_LEVELS.D.includes(LIFF_PREVIEW_ACTION));
  const src = Deno.readTextFileSync(new URL("../relay/index.ts", import.meta.url));
  const at = (s: string) => { const i = src.indexOf(s); assert(i >= 0, s); return i; };
  assert(at("webPreflight(GATE_ORIGINS, req)") < at("action === LIFF_PREVIEW_ACTION"));
  assert(at("action === LIFF_PREVIEW_ACTION") < at("gateWebRequest("));
});
