import { assertEquals } from "jsr:@std/assert@1";
import {
  ASK_CARDS_DEFAULT, CARDS_MAX, EXEC_CARDS_DEFAULT, handleGroupAction, type GroupDeps, inviteCaps, inviteCards, MEMBER_PERMS,
} from "./groups.ts";

const U = "11111111-1111-1111-1111-111111111111";

function mk() {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps: GroupDeps = {
    rpc: (fn, args) => {
      calls.push({ fn, args });
      return Promise.resolve({ data: { id: "5f0c4f0e-1111-4111-8111-111111111111", kind: "room", uses: 1 }, error: null });
    },
    ring: () => Promise.resolve(),
    signedUser: () => Promise.resolve(U),
    sha256Hex: () => Promise.resolve("0".repeat(64)),
    newCode: () => "abcdefghijklmnopqrstuvwx",
  };
  return { deps, calls };
}
const create = (deps: GroupDeps, body: Record<string, unknown>) =>
  handleGroupAction(deps, { id: "H" }, "group_invite_create", { kind: "room", room: "g1", ...body });

Deno.test("#5896 預設張數：擁有者 12-22 定詢問卡 10、執行卡 3，上限 99；畫面從 whoami 讀得到預設", () => {
  assertEquals([ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT, CARDS_MAX], [10, 3, 99]);
  const caps = inviteCaps(null);
  assertEquals([caps.ask_cards_default, caps.exec_cards_default], [10, 3]);
});

Deno.test("#5896 權限高於只看：沒給張數補預設，給了照用", () => {
  for (const perm of MEMBER_PERMS.filter((p) => p !== "view")) {
    assertEquals(inviteCards(perm, undefined, undefined), { ask: 10, exec: 3 }, perm);
    assertEquals(inviteCards(perm, null, null), { ask: 10, exec: 3 }, perm);
    assertEquals(inviteCards(perm, 0, 99), { ask: 0, exec: 99 }, perm);
    assertEquals(inviteCards(perm, 25, undefined), { ask: 25, exec: 3 }, perm);
  }
});

Deno.test("#5896 只看或沒給權限：不帶卡片（存空），給了什麼張數都忽略", () => {
  assertEquals(inviteCards("view", undefined, undefined), { ask: null, exec: null });
  assertEquals(inviteCards("view", 5, 5), { ask: null, exec: null });
  assertEquals(inviteCards("view", -1, "x"), { ask: null, exec: null });
  assertEquals(inviteCards(undefined, -1, 1.5), { ask: null, exec: null });
  assertEquals(inviteCards(undefined, undefined, undefined), { ask: null, exec: null });
});

Deno.test("#5896 能問以上時張數不合法一律拒：負數、小數、超過上限、不是數字", () => {
  for (const bad of [-1, 1.5, CARDS_MAX + 1, "10", true, Number.NaN]) {
    assertEquals(inviteCards("ask", bad, undefined), false, String(bad));
    assertEquals(inviteCards("ask", undefined, bad), false, String(bad));
  }
});

Deno.test("#5896 建立邀請：張數照判斷結果傳給資料庫；只看時給了什麼都存空", async () => {
  const ok = mk();
  assertEquals((await create(ok.deps, {})).status, 200);
  assertEquals([ok.calls[0].args.p_ask_cards, ok.calls[0].args.p_exec_cards], [null, null]);
  const view = mk();
  assertEquals((await create(view.deps, { perm: "view", ask_cards: 5 })).status, 200);
  assertEquals([view.calls[0].args.p_ask_cards, view.calls[0].args.p_exec_cards], [null, null]);
  const ignored = mk();
  assertEquals((await create(ignored.deps, { perm: "view", ask_cards: -1 })).status, 200);
  assertEquals([ignored.calls[0].args.p_ask_cards, ignored.calls[0].args.p_exec_cards], [null, null]);
});
