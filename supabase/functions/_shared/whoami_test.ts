import { assertEquals } from "jsr:@std/assert@1";
import { CLOUD_AGENT_VERSION } from "./cloud_agent_version.ts";
import { whoamiBody } from "./whoami.ts";

Deno.test("whoami：最新版回的是雲端代理範本的版號，不是電腦版的", async () => {
  assertEquals(whoamiBody({ id: "N1", bell_topic: "b" }), { node: "N1", bell_topic: "b", latest_version: CLOUD_AGENT_VERSION, update_channel: "stable" });
});

Deno.test("relay whoami 動作走這支處理函式", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  assertEquals(src.includes("...whoamiBody(me)"), true);
});
