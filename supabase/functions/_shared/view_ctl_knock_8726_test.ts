import { assertEquals } from "jsr:@std/assert@1";
import { handleTermViewAction, type TermViewDeps, VIEW_KNOCK } from "./term_view_ctl.ts";

const ID = "11111111-2222-4333-8444-555555555555";
const USER = "99999999-2222-4333-8444-555555555555";
const me = { id: "pc9" };
const BASE = { status: "paused", end_reason: null, t_eph_pub: "a".repeat(43), t_sig: "b".repeat(86), expires_s: 5 };

function deps(data: unknown) {
  const rang: [string, Record<string, unknown> | undefined, unknown][] = [];
  const d: TermViewDeps = {
    rpc: () => Promise.resolve({ data: data as never, error: null }),
    ring: (t, p, ref) => { rang.push([t, p, ref]); return Promise.resolve(); },
  };
  return { d, rang };
}

Deno.test("#8726 驗收一：暫停、繼續、結束時後台給了被看那台的門鈴代號，就從看畫面同一個常駐連線指令敲一聲；回給看的那方的內容不變", async () => {
  for (const [state, status] of [["paused", "paused"], ["watching", "watching"], ["ended", "ended"]]) {
    const { d, rang } = deps({ ...BASE, status, view_topics: ["bell-pc1"] });
    const r = await handleTermViewAction(d, me, "term_view_report", { id: ID, state }, USER);
    assertEquals(r, { status: 200, body: { ...BASE, status } }, state);
    assertEquals(rang, [["bell-pc1", {}, VIEW_KNOCK]], state);
    assertEquals(VIEW_KNOCK, { cmd: "view_req" });
  }
});

Deno.test("#8726 驗收三：狀態沒變（定時回報、只查）、後台沒給、給的不是文字、後台回錯，都不敲", async () => {
  for (const data of [BASE, { ...BASE, view_topics: [] }, { ...BASE, view_topics: [7, null, ""] }, { ...BASE, view_topics: "bell-pc1" }, { error: "not_found" }]) {
    const { d, rang } = deps(data);
    await handleTermViewAction(d, me, "term_view_report", { id: ID, state: "paused" }, USER);
    assertEquals(rang, [], JSON.stringify(data));
  }
  const { d, rang } = deps({ ...BASE, view_topics: ["bell-pc1"] });
  assertEquals((await handleTermViewAction(d, me, "term_view_report", { id: ID, state: "paused" }, null)).status, 403);
  assertEquals(rang, [], "沒簽章不碰後台也不敲");
});
