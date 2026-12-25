import { assertEquals } from "jsr:@std/assert@1";
import type { AttachDeps } from "./attachments.ts";
import { createSweepTick, SWEEP_BATCH, SWEEP_EVERY_MS, SWEEP_ROUNDS } from "./attachments_sweep_tick.ts";

function store(expired: number, removeOk = true) {
  let left = Array.from({ length: expired }, (_, i) => ({ id: `i${i}`, path: `p${i}` }));
  const removed: string[] = [];
  let asked = 0;
  const deps = {
    storage: { remove: (paths: string[]) => { if (removeOk) removed.push(...paths); return Promise.resolve(removeOk); } },
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === "asn_relay_attach_sweep") {
        asked++;
        return Promise.resolve({ data: left.slice(0, args.p_limit as number), error: null });
      }
      const ids = args.p_ids as string[];
      left = left.filter((r) => !ids.includes(r.id));
      return Promise.resolve({ data: { marked: ids.length }, error: null });
    },
  } as unknown as AttachDeps;
  return { deps, removed, asked: () => asked, left: () => left.length };
}

function clock() {
  let t = 1_000_000;
  const jobs: Promise<unknown>[] = [];
  return { now: () => t, go: (ms: number) => { t += ms; }, background: (p: Promise<unknown>) => { jobs.push(p); }, settle: () => Promise.all(jobs) };
}

Deno.test("沒有人再傳檔案，過期的檔案照樣會被清掉；一次清不完就分幾批清", async () => {
  const s = store(SWEEP_BATCH * 2 + 7), c = clock();
  assertEquals(createSweepTick(s.deps, c)(), true);
  await c.settle();
  assertEquals([s.removed.length, s.left(), s.asked()], [SWEEP_BATCH * 2 + 7, 0, 3]);
});

Deno.test("隔幾個小時才清一次，中間再多次回報也不重複查", async () => {
  const s = store(1), c = clock(), tick = createSweepTick(s.deps, c);
  assertEquals([tick(), tick()], [true, false]);
  c.go(SWEEP_EVERY_MS - 1);
  assertEquals(tick(), false);
  c.go(1);
  assertEquals(tick(), true);
  await c.settle();
  assertEquals(s.asked(), 2);
});

Deno.test("檔案刪不掉就停手，留到下一次；一次最多清固定幾批", async () => {
  const bad = store(SWEEP_BATCH * 3, false), c = clock();
  createSweepTick(bad.deps, c)();
  await c.settle();
  assertEquals([bad.asked(), bad.left()], [1, SWEEP_BATCH * 3]);
  const many = store(SWEEP_BATCH * (SWEEP_ROUNDS + 2));
  createSweepTick(many.deps, c)();
  await c.settle();
  assertEquals([many.asked(), many.left()], [SWEEP_ROUNDS, SWEEP_BATCH * 2]);
});

Deno.test("收發室：電腦回報名單時會順手清過期檔案", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  const at = src.indexOf('if (action === "roster" && req.method === "POST")');
  assertEquals(at > 0 && src.slice(at, src.indexOf('if (action === "', at + 10)).includes("sweepTick();"), true);
});
