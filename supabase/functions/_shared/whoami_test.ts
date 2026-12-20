import { assertEquals } from "jsr:@std/assert@1";
import { handleWhoami, UPDATE_CHANNEL, type WhoamiDeps } from "./whoami.ts";

const me = { id: "N1", bell_topic: "b" };
const deps = (data: unknown, error: unknown = null): WhoamiDeps => ({ rpc: () => Promise.resolve({ data, error }) });

Deno.test("whoami：帶最新版與更新通道", async () => {
  assertEquals(await handleWhoami(deps("0.3.53"), me), { node: "N1", bell_topic: "b", latest_version: "0.3.53", update_channel: "stable" });
  assertEquals(UPDATE_CHANNEL, "stable");
});

Deno.test("whoami：發版表沒有列時不帶最新版，不編造", async () => {
  assertEquals(await handleWhoami(deps(null), me), { node: "N1", bell_topic: "b", update_channel: "stable" });
});

Deno.test("whoami：版號格式不對不帶（不放預發布、不放亂字）", async () => {
  for (const bad of ["", "0.3", "v0.3.53", "0.3.53-beta", 5, {}, "0.3.53\n"]) {
    assertEquals(await handleWhoami(deps(bad), me), { node: "N1", bell_topic: "b", update_channel: "stable" }, String(bad));
  }
});

Deno.test("whoami：資料庫出錯或丟例外時照樣回節點與門鈴代號，不讓心跳失敗", async () => {
  assertEquals(await handleWhoami(deps(null, { message: "boom" }), me), { node: "N1", bell_topic: "b", update_channel: "stable" });
  const thrower: WhoamiDeps = { rpc: () => Promise.reject(new Error("down")) };
  assertEquals(await handleWhoami(thrower, me), { node: "N1", bell_topic: "b", update_channel: "stable" });
});

Deno.test("relay whoami 動作走這支處理函式", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  assertEquals(src.includes("await handleWhoami("), true);
});
