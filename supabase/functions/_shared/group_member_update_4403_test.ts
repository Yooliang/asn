import { assert, assertEquals } from "jsr:@std/assert@1";
import { GROUP_ACTIONS, groupErrorText, handleGroupAction, type GroupDeps } from "./groups.ts";
import { WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

const U = "11111111-1111-1111-1111-111111111111";
const REF = "22222222-2222-2222-2222-222222222222";

function mk(reply: Record<string, unknown> = { ok: true }, web = false) {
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

Deno.test("#4403 改身分備註：只帶備註，先清理再送；清掉傳 null；回傳不帶備註", async () => {
  assert(GROUP_ACTIONS.has("group_member_update"));
  const t = mk();
  const r = await call({ room: "g1", member: `x:${REF}`, ai_note: " 案主\n公司 " }, t);
  assertEquals(r, { status: 200, body: { ok: true } });
  assertEquals(t.calls[0], { fn: "asn_relay_group_member_update", args: { p_user: U, p_node: "H", p_room: "g1", p_ref: REF, p_ai_note: "案主公司" } });
  const clear = mk();
  await call({ room: "g1", member: `x:${REF}`, ai_note: null }, clear);
  assertEquals(clear.calls[0].args.p_ai_note, null);
});

Deno.test("#4403 改身分備註：不再收權限與同意欄位；成員鍵原文、沒帶備註、備註太長或格式不對，都在打資料庫之前就擋", async () => {
  for (const body of [
    { room: "g1", member: `x:${REF}`, perm: "view" },
    { room: "g1", member: `x:${REF}`, ai_note: "案主", perm: "view" },
    { room: "g1", member: `x:${REF}`, ai_note: "案主", consent: true },
    { room: "g1", member: `~u:${REF}`, ai_note: "案主" },
    { room: "g1", member: `x:${REF}` },
    { room: "g1", member: `x:${REF}`, ai_note: "甲".repeat(51) },
    { room: "g1", member: `x:${REF}`, ai_note: 5 },
    { member: `x:${REF}`, ai_note: "案主" },
  ]) {
    const t = mk();
    const r = await call(body, t);
    assertEquals(r.status, 400, JSON.stringify(body));
    assertEquals(t.calls.length, 0, JSON.stringify(body));
  }
});

Deno.test("#4403 改身分備註：邀請人以外被拒，白話對得上；改權限的錯誤代碼已拿掉；網頁第一版不提供", async () => {
  const r = await call({ room: "g1", member: `x:${REF}`, ai_note: "案主" }, mk({ error: "not_inviter" }));
  assertEquals(r.status, 403);
  assertEquals((r.body as { detail: string }).detail, "只有邀請這位的人可以改他的身分備註");
  assertEquals(groupErrorText("not_inviter"), "只有邀請這位的人可以改他的身分備註");
  assertEquals(groupErrorText("not_host_perm"), groupErrorText("沒有這個代碼"));
  assert(WEB_DENIED_ACTIONS.has("group_member_update") && !WEB_ALLOWED_ACTIONS.has("group_member_update"));
  assert(WEB_ACTION_LEVELS["待定"].includes("group_member_update"));
});
