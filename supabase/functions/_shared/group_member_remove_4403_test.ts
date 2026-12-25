import { assert, assertEquals } from "jsr:@std/assert@1";
import { GROUP_ACTIONS, groupErrorText, handleGroupAction, type GroupDeps } from "./groups.ts";
import { WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

const U = "11111111-1111-1111-1111-111111111111";
const REF = "22222222-2222-2222-2222-222222222222";

function mk(reply: Record<string, unknown> = { ok: true, bell_topics: ["bell-a", "bell-b"] }) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const rung: string[] = [];
  const deps: GroupDeps = {
    rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data: reply, error: null }); },
    ring: (t) => { rung.push(t); return Promise.resolve(); },
    signedUser: () => Promise.resolve(U),
    sha256Hex: () => Promise.resolve("0".repeat(64)),
    newCode: () => "abcdefghijklmnopqrstuvwx",
  };
  return { deps, calls, rung };
}

Deno.test("#4403 移出成員：只收 x:<member_ref>，交給資料庫的是對外代號，敲完門鈴不回 bell_topics", async () => {
  assert(GROUP_ACTIONS.has("group_member_remove"));
  const t = mk();
  const r = await handleGroupAction(t.deps, { id: "H" }, "group_member_remove", { room: "g1", member: `x:${REF}` });
  assertEquals(r.status, 200);
  assertEquals(r.body, { ok: true });
  assertEquals(t.calls, [{ fn: "asn_relay_group_member_remove", args: { p_user: U, p_node: "H", p_room: "g1", p_ref: REF } }]);
  assertEquals(t.rung, ["bell-a", "bell-b"]);
});

Deno.test("#4403 移出成員：成員鍵原文、沒有群組、格式不對都在打資料庫之前就擋", async () => {
  for (const body of [
    { room: "g1", member: `~u:${REF}` },
    { room: "g1", member: REF },
    { room: "g1", member: "x:not-a-uuid" },
    { room: "g1", member: `x:${REF}x` },
    { room: "g1", member: "H~財務" },
    { room: "g1" },
    { member: `x:${REF}` },
    { room: "g1", member: 5 },
  ]) {
    const t = mk();
    const r = await handleGroupAction(t.deps, { id: "H" }, "group_member_remove", body);
    assertEquals(r.status, 400, JSON.stringify(body));
    assertEquals(t.calls.length, 0, JSON.stringify(body));
  }
});

Deno.test("#4403 移出成員：主持人以外的人被拒、主持人移出自己要先交接，錯誤碼與白話都對得上", async () => {
  const notHost = await handleGroupAction(mk({ error: "not_host_remove" }).deps, { id: "H" }, "group_member_remove", { room: "g1", member: `x:${REF}` });
  assertEquals(notHost.status, 403);
  assertEquals((notHost.body as { detail: string }).detail, "只有主持人可以把人移出群組");
  assertEquals(groupErrorText("not_host_remove"), "只有主持人可以把人移出群組");
  const self = await handleGroupAction(mk({ error: "host_must_transfer" }).deps, { id: "H" }, "group_member_remove", { room: "g1", member: `x:${REF}` });
  assertEquals(self.status, 409);
  assertEquals((self.body as { error: string }).error, "host_must_transfer");
});

Deno.test("#4403 移出成員：網頁第一版不提供，明列在禁止清單、級別待定", () => {
  assert(WEB_DENIED_ACTIONS.has("group_member_remove"));
  assert(!WEB_ALLOWED_ACTIONS.has("group_member_remove"));
  assert(WEB_ACTION_LEVELS["待定"].includes("group_member_remove"));
});
