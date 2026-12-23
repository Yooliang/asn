import { assert, assertEquals } from "jsr:@std/assert@1";
import { CONSENT_VERSION, GROUP_ACTIONS, groupErrorText, handleGroupAction, type GroupDeps } from "./groups.ts";
import { WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

const U = "11111111-1111-1111-1111-111111111111";
const REF = "22222222-2222-2222-2222-222222222222";

function mk(reply: Record<string, unknown> = { ok: true, perm: "view", ai_note: null }, web = false) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps: GroupDeps = {
    rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data: reply, error: null }); },
    ring: () => Promise.resolve(),
    signedUser: () => Promise.resolve(U),
    sha256Hex: () => Promise.resolve("0".repeat(64)),
    newCode: () => "abcdefghijklmnopqrstuvwx",
    web,
  };
  return { deps, calls };
}
const call = (body: Record<string, unknown>, t = mk()) => handleGroupAction(t.deps, { id: "H" }, "group_member_update", body);

Deno.test("#4403 調整成員：往下調權限只帶權限；改身分備註才帶備註，清掉傳 null", async () => {
  assert(GROUP_ACTIONS.has("group_member_update"));
  const t = mk();
  assertEquals((await call({ room: "g1", member: `x:${REF}`, perm: "view" }, t)).status, 200);
  assertEquals(t.calls[0], { fn: "asn_relay_group_member_update", args: {
    p_user: U, p_node: "H", p_room: "g1", p_ref: REF, p_perm: "view", p_note_set: false, p_ai_note: null, p_consent_version: null,
  } });
  const n = mk();
  await call({ room: "g1", member: `x:${REF}`, ai_note: " 案主\n公司 " }, n);
  assertEquals(n.calls[0].args.p_note_set, true);
  assertEquals(n.calls[0].args.p_ai_note, "案主公司");
  assertEquals(n.calls[0].args.p_perm, null);
  const clear = mk();
  await call({ room: "g1", member: `x:${REF}`, ai_note: null }, clear);
  assertEquals([clear.calls[0].args.p_note_set, clear.calls[0].args.p_ai_note], [true, null]);
});

Deno.test("#4403 調整成員：往上調受上線開關限制，沒勾同意被拒；網頁路線另外擋", async () => {
  for (const [body, code] of [
    [{ perm: "ask", consent: true }, "perm_over_max"],
    [{ perm: "do", consent: true }, "perm_over_max"],
    [{ perm: "boss" }, "bad_request"],
  ] as const) {
    const t = mk();
    const r = await call({ room: "g1", member: `x:${REF}`, ...body }, t);
    assertEquals((r.body as { error: string }).error, code, JSON.stringify(body));
    assertEquals(t.calls.length, 0);
  }
  const web = mk(undefined, true);
  assertEquals(((await call({ room: "g1", member: `x:${REF}`, perm: "do", consent: true }, web)).body as { error: string }).error, "perm_web_denied");
  const ok = mk();
  await call({ room: "g1", member: `x:${REF}`, perm: "view", consent: true }, ok);
  assertEquals(ok.calls[0].args.p_consent_version, CONSENT_VERSION);
});

Deno.test("#4403 調整成員：成員鍵原文、什麼都沒改、備註太長或格式不對，都在打資料庫之前就擋", async () => {
  for (const body of [
    { room: "g1", member: `~u:${REF}`, perm: "view" },
    { room: "g1", member: `x:${REF}` },
    { room: "g1", member: `x:${REF}`, perm: null },
    { room: "g1", member: `x:${REF}`, ai_note: "甲".repeat(51) },
    { room: "g1", member: `x:${REF}`, ai_note: 5 },
    { room: "g1", member: `x:${REF}`, perm: "view", consent: "yes" },
    { member: `x:${REF}`, perm: "view" },
  ]) {
    const t = mk();
    const r = await call(body, t);
    assertEquals(r.status, 400, JSON.stringify(body));
    assertEquals(t.calls.length, 0, JSON.stringify(body));
  }
});

Deno.test("#4403 調整成員：主持人以外改權限、邀請人以外改備註都被拒，白話對得上；網頁第一版不提供", async () => {
  for (const [code, text] of [["not_host_perm", "只有主持人可以改成員的權限"], ["not_inviter", "只有邀請這位的人可以改他的身分備註"]]) {
    const r = await call({ room: "g1", member: `x:${REF}`, perm: "view" }, mk({ error: code }));
    assertEquals(r.status, 403);
    assertEquals((r.body as { detail: string }).detail, text);
    assertEquals(groupErrorText(code), text);
  }
  assert(WEB_DENIED_ACTIONS.has("group_member_update") && !WEB_ALLOWED_ACTIONS.has("group_member_update"));
  assert(WEB_ACTION_LEVELS["待定"].includes("group_member_update"));
});
