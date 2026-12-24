import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  AI_NOTE_MAX, cleanAiNote, CONSENT_VERSION, groupErrorText, handleGroupAction, type GroupDeps, INVITE_CODE_RE, inviteCaps, inviteLink,
  LIFF_INVITE_ORIGIN, LIFF_INVITE_PATH, liffInviteBase, MEMBER_PERM_MAX, MEMBER_PERMS, memberPermCheck, WEB_PERM_MAX,
} from "./groups.ts";
import { WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

const U = "11111111-1111-1111-1111-111111111111";
const CODE = "abcdefghijklmnopqrstuvwx";
const LIFF_ID = "2000000000-AbCdEf12";
const LIFF_BASE = LIFF_INVITE_ORIGIN + LIFF_ID + LIFF_INVITE_PATH;

function mk(extra: Partial<GroupDeps> = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps: GroupDeps = {
    rpc: (fn, args) => {
      if (fn === "asn_relay_card_default_get") return Promise.resolve({ data: { ask: null, exec: null }, error: null });
      calls.push({ fn, args });
      return Promise.resolve({ data: { id: "5f0c4f0e-1111-4111-8111-111111111111", kind: "room", uses: 1 }, error: null });
    },
    ring: () => Promise.resolve(),
    signedUser: () => Promise.resolve(U),
    sha256Hex: () => Promise.resolve("0".repeat(64)),
    newCode: () => CODE,
    ...extra,
  };
  return { deps, calls };
}
const me = { id: "H" };
const create = (deps: GroupDeps, body: Record<string, unknown>) => handleGroupAction(deps, me, "group_invite_create", { kind: "room", room: "g1", ...body });
const envOf = (m: Record<string, string>) => (k: string) => m[k];

Deno.test("#4392 舊版用戶端不帶新欄位：照常建立，邀請對象當 asn、不寫權限、不記同意，連結照舊", async () => {
  const t = mk();
  const r = await create(t.deps, {});
  assertEquals(r.status, 200, JSON.stringify(r.body));
  assertEquals(t.calls.length, 1);
  assertEquals(t.calls[0].fn, "asn_relay_group_invite_create");
  const a = t.calls[0].args;
  assertEquals([a.p_invitee, a.p_perm, a.p_ai_note, a.p_consent_version], ["asn", null, null, null]);
  assertEquals(r.body.link, inviteLink(CODE));
});

Deno.test("#4392 上線開關：權限高於 MEMBER_PERM_MAX 一律在打資料庫前擋下；開關現在是「只看」", async () => {
  assertEquals(MEMBER_PERM_MAX, "view");
  for (const perm of MEMBER_PERMS) {
    const t = mk();
    const r = await create(t.deps, { perm, consent: true });
    const over = MEMBER_PERMS.indexOf(perm) > MEMBER_PERMS.indexOf(MEMBER_PERM_MAX);
    assertEquals(r.status, over ? 403 : 200, perm);
    assertEquals(t.calls.length, over ? 0 : 1, perm);
    if (over) assertEquals(r.body.error, "perm_over_max", perm);
    else assertEquals(t.calls[0].args.p_perm, perm);
  }
});

Deno.test("#4392 檢查函式：高於只看沒有同意被拒；網頁路線高於「能問」被拒（開關放寬後也一樣）", () => {
  assertEquals(WEB_PERM_MAX, "ask");
  assertEquals(memberPermCheck(undefined, { web: false, consent: false }), null);
  assertEquals(memberPermCheck("view", { web: true, consent: false }), null);
  assertEquals(memberPermCheck("ask", { web: false, consent: false, max: "do" }), "consent_required");
  assertEquals(memberPermCheck("ask", { web: false, consent: true, max: "do" }), null);
  assertEquals(memberPermCheck("do", { web: false, consent: true, max: "do" }), null);
  assertEquals(memberPermCheck("ask", { web: true, consent: true, max: "do" }), null);
  assertEquals(memberPermCheck("do", { web: true, consent: true, max: "do" }), "perm_web_denied");
  assertEquals(memberPermCheck("do", { web: false, consent: true, max: "ask" }), "perm_over_max");
  for (const bad of ["admin", "", 1, true, {}]) assertEquals(memberPermCheck(bad, { web: false, consent: true, max: "do" }), "bad_request", String(bad));
});

Deno.test("#4392 建立邀請走同一支檢查函式：網頁路線帶的旗標有傳進去", async () => {
  const src = await Deno.readTextFile(new URL("./groups.ts", import.meta.url));
  const body = src.slice(src.indexOf('case "group_invite_create"'), src.indexOf('case "group_invite_revoke"'));
  assert(body.includes("memberPermCheck(b.perm, { web: deps.web === true, consent })"), "建立邀請要呼叫 memberPermCheck");
  const index = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  assert(index.includes("web: web !== null, liffInviteBase: LIFF_INVITE_BASE"), "relay 要把網頁旗標與 LIFF 連結前綴交給群組動作");
});

Deno.test("#4392 同意紀錄：勾了才記固定版本號；不是布林一律 bad_request", async () => {
  const yes = mk();
  await create(yes.deps, { perm: "view", consent: true });
  assertEquals(yes.calls[0].args.p_consent_version, CONSENT_VERSION);
  const no = mk();
  await create(no.deps, { perm: "view", consent: false });
  assertEquals(no.calls[0].args.p_consent_version, null);
  for (const bad of ["yes", 1, CONSENT_VERSION, {}]) {
    const t = mk();
    assertEquals((await create(t.deps, { consent: bad })).status, 400, String(bad));
    assertEquals(t.calls.length, 0);
  }
});

Deno.test("#4392 身分備註：去掉換行與控制字元、去頭尾空白；超過 50 字被拒；空的當沒寫", async () => {
  assertEquals(AI_NOTE_MAX, 50);
  assertEquals(cleanAiNote(" 客戶\n王\t先生\u0007 "), "客戶王先生");
  assertEquals(cleanAiNote("甲\u2028乙\u2029丙"), "甲乙丙");
  assertEquals(cleanAiNote("字".repeat(50)), "字".repeat(50));
  assertEquals(cleanAiNote("字".repeat(51)), false);
  assertEquals(cleanAiNote("\n\n"), null);
  assertEquals(cleanAiNote(undefined), null);
  assertEquals(cleanAiNote(5), false);
  const t = mk();
  await create(t.deps, { ai_note: "財務\r\n窗口" });
  assertEquals(t.calls[0].args.p_ai_note, "財務窗口");
  const long = mk();
  assertEquals((await create(long.deps, { ai_note: "字".repeat(51) })).status, 400);
  assertEquals(long.calls.length, 0);
});

Deno.test("#4392 LINE 邀請開關：沒設 LIFF 就回 line_invite_off、不打資料庫；設了就回 LIFF 連結，碼與原本同一套", async () => {
  const off = mk();
  const r = await create(off.deps, { invitee: "line" });
  assertEquals(r.status, 409);
  assertEquals(r.body, { error: "line_invite_off", detail: groupErrorText("line_invite_off") });
  assertEquals(off.calls.length, 0);
  const on = mk({ liffInviteBase: LIFF_BASE });
  const ok = await create(on.deps, { invitee: "line" });
  assertEquals(ok.status, 200);
  assertEquals(on.calls[0].args.p_invitee, "line");
  assertEquals(ok.body.link, LIFF_BASE + CODE);
  assert(INVITE_CODE_RE.test(String(ok.body.link).slice(LIFF_BASE.length)));
  const asn = mk({ liffInviteBase: LIFF_BASE });
  assertEquals((await create(asn.deps, {})).body.link, inviteLink(CODE));
  const bad = mk({ liffInviteBase: LIFF_BASE });
  assertEquals((await create(bad.deps, { invitee: "guest" })).status, 400);
});

Deno.test("#4392 LIFF 連結前綴：要 LINE Login channel、LIFF 來源、LIFF ID 三樣都設好才開；照共用案例的前綴與路徑", async () => {
  const v = JSON.parse(await Deno.readTextFile(new URL("../../../shared/test-vectors/invite-link.json", import.meta.url)));
  assertEquals([LIFF_INVITE_ORIGIN, LIFF_INVITE_PATH], [v.liff.origin, v.liff.path]);
  const full = { ASN_LINE_LOGIN_CHANNEL_ID: "2000000000", ASN_LIFF_ORIGINS: "https://liff.example.app", ASN_LIFF_ID: LIFF_ID };
  assertEquals(liffInviteBase(envOf(full)), LIFF_BASE);
  for (const k of Object.keys(full)) {
    const m: Record<string, string> = { ...full };
    delete m[k];
    assertEquals(liffInviteBase(envOf(m)), null, k);
  }
  for (const id of ["", "abc", "2000000000-AbCd/ef", "2000000000-AbCdEf12?x=1", "../2000000000-AbCdEf12"]) {
    assertEquals(liffInviteBase(envOf({ ...full, ASN_LIFF_ID: id })), null, id);
  }
});

Deno.test("#4392 帳號讀取動作帶 line_invite 與 perm_max，給邀請畫面變灰用", async () => {
  assertEquals(inviteCaps(null), { line_invite: false, perm_max: MEMBER_PERM_MAX, ask_cards_default: 10, exec_cards_default: 3 });
  assertEquals(inviteCaps(LIFF_BASE), { line_invite: true, perm_max: MEMBER_PERM_MAX, ask_cards_default: 10, exec_cards_default: 3 });
  const index = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  const whoami = index.slice(index.indexOf('action === "whoami"'), index.indexOf('action === "account_flags"'));
  assert(whoami.includes("myCardDefaults(whoRpc, me.id)") && whoami.includes("...inviteCaps(LIFF_INVITE_BASE, await mine)"), "whoami 要帶 inviteCaps，預設張數讀本人帳號上的");
});

Deno.test("#4392 身分備註讀取：新動作打 asn_relay_group_note_list，帶簽章本人；#6737 網頁放行（A 級）", async () => {
  const t = mk();
  const r = await handleGroupAction(t.deps, me, "group_note_list", { room: "g1" });
  assertEquals(r.status, 200);
  assertEquals(t.calls[0].fn, "asn_relay_group_note_list");
  assertEquals(t.calls[0].args, { p_user: U, p_node: "H", p_room: "g1" });
  const none = mk({ signedUser: () => Promise.resolve(null) });
  assertEquals((await handleGroupAction(none.deps, me, "group_note_list", { room: "g1" })).status, 401);
  assertEquals(none.calls.length, 0);
  const bad = mk();
  assertEquals((await handleGroupAction(bad.deps, me, "group_note_list", { room: "../x" })).status, 400);
  assert(!WEB_DENIED_ACTIONS.has("group_note_list"));
  assert(WEB_ALLOWED_ACTIONS.has("group_note_list"));
  assert(WEB_ACTION_LEVELS.A.includes("group_note_list"));
});

Deno.test("#5911 建立邀請同時回 ASN 與 LINE 兩條連結：同一個碼、同一次資料庫呼叫，新畫面不送 invitee", async () => {
  const on = mk({ liffInviteBase: LIFF_BASE });
  const r = await create(on.deps, {});
  assertEquals(r.status, 200);
  assertEquals(on.calls.length, 1);
  assertEquals(on.calls[0].args.p_invitee, "asn");
  assertEquals(r.body.link, inviteLink(CODE));
  assertEquals(r.body.line_link, LIFF_BASE + CODE);
  assertEquals(String(r.body.link).slice(-CODE.length), String(r.body.line_link).slice(-CODE.length));
  assertEquals(r.body.code, CODE);
});

Deno.test("#5911 LINE 邀請關著：邀請照樣建得起來，只是沒有 line_link；舊版送 invitee=line 仍回 line_invite_off", async () => {
  const off = mk();
  const r = await create(off.deps, {});
  assertEquals(r.status, 200);
  assertEquals(off.calls.length, 1);
  assertEquals(r.body.link, inviteLink(CODE));
  assertEquals("line_link" in r.body, false);
  const legacy = mk();
  assertEquals((await create(legacy.deps, { invitee: "line" })).status, 409);
  assertEquals(legacy.calls.length, 0);
});

Deno.test("#5911 舊版送 invitee=line 且 LINE 開著：link 照舊是 LIFF 連結，另外帶 line_link，不壞", async () => {
  const on = mk({ liffInviteBase: LIFF_BASE });
  const r = await create(on.deps, { invitee: "line" });
  assertEquals(r.status, 200);
  assertEquals(on.calls[0].args.p_invitee, "line");
  assertEquals(r.body.link, LIFF_BASE + CODE);
  assertEquals(r.body.line_link, LIFF_BASE + CODE);
});
