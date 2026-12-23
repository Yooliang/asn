import { assert, assertEquals } from "jsr:@std/assert@1";
import { ASK_CARDS_DEFAULT, CARDS_MAX, EXEC_CARDS_DEFAULT } from "./card_quota.ts";
import { type GroupDeps, handleGroupAction, inviteCaps, myCardDefaults } from "./groups.ts";
import { WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS } from "./web_session.ts";

const U = "33333333-3333-3333-3333-333333333333";
function mk(data: unknown = { ask: 4, exec: 0 }, signed: string | null = U) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return Promise.resolve({ data, error: null });
    },
    ring: () => Promise.resolve(),
    signedUser: () => Promise.resolve(signed),
    sha256Hex: () => Promise.resolve("0".repeat(64)),
    newCode: () => "abcdefghijklmnopqrstuvwx",
  } as unknown as GroupDeps;
  return { deps, calls };
}
const setDefault = (deps: GroupDeps, body: unknown) => handleGroupAction(deps, { id: "R3" }, "group_card_default_set", body);

Deno.test("#5959 設預設：本人簽章、帶 0 到上限的整數才打資料庫，帶上限給資料庫再擋一次", async () => {
  const t = mk();
  const r = await setDefault(t.deps, { ask: 4, exec: 0 });
  assertEquals([r.status, r.body], [200, { ask: 4, exec: 0 }]);
  assertEquals(t.calls, [{ fn: "asn_relay_group_card_default_set", args: { p_user: U, p_node: "R3", p_ask: 4, p_exec: 0, p_max: CARDS_MAX } }]);
  assertEquals((await setDefault(mk().deps, { ask: CARDS_MAX, exec: 0 })).status, 200);
});

Deno.test("#5959 設預設：負數、小數、超過上限、字串、少一個都在打資料庫前回 bad_request", async () => {
  for (const body of [{ ask: -1, exec: 0 }, { ask: 1.5, exec: 0 }, { ask: CARDS_MAX + 1, exec: 0 }, { ask: "3", exec: 0 }, { ask: 3 }, { exec: 3 }, null, [3, 3]]) {
    const t = mk();
    const r = await setDefault(t.deps, body);
    assertEquals([r.status, r.body.error], [400, "bad_request"], JSON.stringify(body));
    assertEquals(t.calls.length, 0, JSON.stringify(body));
  }
});

Deno.test("#5959 設預設：沒有本人簽章（只有設備金鑰）401；資料庫說不是本人的設備回 403", async () => {
  const none = mk({ ask: 1, exec: 1 }, null);
  assertEquals((await setDefault(none.deps, { ask: 1, exec: 1 })).status, 401);
  assertEquals(none.calls.length, 0);
  const r = await setDefault(mk({ error: "forbidden" }).deps, { ask: 1, exec: 1 });
  assertEquals([r.status, r.body.error], [403, "forbidden"]);
});

Deno.test("#5959 設預設：網頁路線跟補卡同級（B）", () => {
  assert(WEB_ALLOWED_ACTIONS.has("group_card_default_set"));
  assert(WEB_ACTION_LEVELS.B.includes("group_card_default_set"));
});

Deno.test("#5959 whoami 帶本人的預設：設過回本人的（0 也算），沒設、讀不到或不合法回 10／3", () => {
  const caps = (mine: { ask?: unknown; exec?: unknown } | null) => {
    const c = inviteCaps(null, mine);
    return [c.ask_cards_default, c.exec_cards_default];
  };
  assertEquals(caps({ ask: 4, exec: 0 }), [4, 0]);
  assertEquals(caps({ ask: null, exec: null }), [ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT]);
  assertEquals(caps({ ask: 6, exec: null }), [6, EXEC_CARDS_DEFAULT]);
  assertEquals(caps(null), [ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT]);
  assertEquals(caps({ ask: -1, exec: 1.5 }), [ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT]);
  assertEquals(caps({ ask: CARDS_MAX + 1, exec: "2" }), [ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT]);
  assertEquals(inviteCaps(null), inviteCaps(null, null), "舊的呼叫方式照舊");
});

Deno.test("#5959 whoami 讀本人預設：讀到就回；後台還沒有這支、出錯、丟例外或形狀不對，都寫 log 回空（whoami 照常回 10／3）", async () => {
  const lines: unknown[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => lines.push(a[0]);
  try {
    const calls: unknown[] = [];
    assertEquals(await myCardDefaults((fn, args) => { calls.push([fn, args]); return Promise.resolve({ data: { ask: 4, exec: 0 }, error: null }); }, "R3"), { ask: 4, exec: 0 });
    assertEquals(calls, [["asn_relay_card_default_get", { p_node: "R3" }]]);
    assertEquals(await myCardDefaults(() => Promise.resolve({ data: null, error: { code: "PGRST202" } }), "R3"), null);
    assertEquals(await myCardDefaults(() => Promise.reject(new Error("斷線")), "R3"), null);
    assertEquals(await myCardDefaults(() => Promise.resolve({ data: "x", error: null }), "R3"), null);
  } finally {
    console.warn = orig;
  }
  assertEquals(lines, ["asn_relay_card_default_get", "asn_relay_card_default_get", "asn_relay_card_default_get"], "形狀不對也寫 log，不靜默");
});

const invite = (deps: GroupDeps, body: Record<string, unknown>) => handleGroupAction(deps, { id: "R3" }, "group_invite_create", { kind: "room", room: "g1", ...body });
function mkInvite(mine: { data?: unknown; error?: unknown; throws?: boolean } = { data: { ask: 4, exec: 0 } }) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === "asn_relay_card_default_get") {
        if (mine.throws) return Promise.reject(new Error("down"));
        return Promise.resolve({ data: mine.data ?? null, error: mine.error ?? null });
      }
      return Promise.resolve({ data: { id: "5f0c4f0e-1111-4111-8111-111111111111", kind: "room", uses: 1 }, error: null });
    },
    ring: () => Promise.resolve(),
    signedUser: () => Promise.resolve(U),
    sha256Hex: () => Promise.resolve("0".repeat(64)),
    newCode: () => "abcdefghijklmnopqrstuvwx",
  } as unknown as GroupDeps;
  const sent = () => {
    const c = calls.find((x) => x.fn === "asn_relay_group_invite_create");
    return c ? [c.args.p_ask_cards, c.args.p_exec_cards] : null;
  };
  return { deps, calls, sent };
}

Deno.test("#5959 建立邀請沒帶張數（舊版用戶端）：用邀請人自己設的預設，不是寫死的 10／3", async () => {
  const t = mkInvite();
  assertEquals((await invite(t.deps, {})).status, 200);
  assertEquals(t.sent(), [4, 0]);
  assertEquals(t.calls[0], { fn: "asn_relay_card_default_get", args: { p_node: "R3" } });
  const half = mkInvite();
  assertEquals((await invite(half.deps, { ask_cards: 7 })).status, 200);
  assertEquals(half.sent(), [7, 0], "只帶一種，另一種用邀請人的預設");
});

Deno.test("#5959 建立邀請帶了兩種張數：照帶的，不去讀邀請人的預設", async () => {
  const t = mkInvite();
  assertEquals((await invite(t.deps, { ask_cards: 2, exec_cards: 1 })).status, 200);
  assertEquals(t.sent(), [2, 1]);
  assert(!t.calls.some((c) => c.fn === "asn_relay_card_default_get"));
});

Deno.test("#5959 建立邀請沒帶張數、邀請人沒設或讀不到預設：退回系統預設，邀請照常建", async () => {
  for (const mine of [{ data: { ask: null, exec: null } }, { error: { message: "boom" } }, { throws: true }, { data: "bad" }]) {
    const t = mkInvite(mine);
    assertEquals((await invite(t.deps, {})).status, 200, JSON.stringify(mine));
    assertEquals(t.sent(), [ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT], JSON.stringify(mine));
  }
});

Deno.test("#5959 建立邀請帶了不合法的張數：先擋，不讀預設也不打資料庫", async () => {
  const t = mkInvite();
  assertEquals((await invite(t.deps, { ask_cards: -1 })).status, 400);
  assertEquals(t.calls.length, 0);
});
