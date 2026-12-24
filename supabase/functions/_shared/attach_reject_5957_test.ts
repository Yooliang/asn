import { assertEquals } from "jsr:@std/assert@1";
import { type AttachDeps, handleAttachAction, rejectAttachment, type StorageDeps } from "./attachments.ts";

const EXIF_GPS = "UklGRugAAABXRUJQVlA4WAoAAAAIAAAADwAADwAAVlA4ICwAAADwAQCdASoQABAAAoBCJaACdLoB+AAF9AAA/ccf+QXq3zbdv/iGej1LgAAAAEVYSUaWAAAATU0AKgAAAAgAAgEPAAIAAAAJAAAAJoglAAQAAAABAAAAMAAAAABBU04tdGVzdAAAAAQAAQACAAAAAk4AAAAAAgAFAAAAAwAAAGYAAwACAAAAAkUAAAAABAAFAAAAAwAAAH4AAAAAAAAAGQAAAAEAAAACAAAAAQAAAAAAAAABAAAAeQAAAAEAAAAhAAAAAQAAAAAAAAAB";
const JPEG_GPS = "/9j/4AAQSkZJRgABAQAAAQABAAD/4QCIRXhpZgAATU0AKgAAAAgAAYglAAQAAAABAAAAGgAAAAAABAABAAIAAAACTgAAAAACAAUAAAADAAAAUAADAAIAAAACRQAAAAAEAAUAAAADAAAAaAAAAAAAAAAZAAAAAQAAAAIAAAABAAAAAAAAAAEAAAB5AAAAAQAAACEAAAABAAAAAAAAAAH/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCSiiivBPbP/9k=";
const PLAIN = "UklGRjgAAABXRUJQVlA4ICwAAADwAQCdASoQABAAAoBCJaACdLoB+AAF9AAA/ccf+QXq3zbdv/iGej1LgAAAAA==";
const ID = "00000000-0000-0000-0000-000000000057";
const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

type Call = [string, Record<string, unknown>];
function fake(stored: Uint8Array, opts: { reject?: { data?: unknown; error?: unknown }; commit?: unknown; commitError?: unknown } = {}) {
  const calls: Call[] = [];
  const order: string[] = [];
  const storage: StorageDeps = {
    signUpload: () => Promise.resolve("https://s.example/up"),
    info: () => Promise.resolve({ size: stored.length, mime: "image/webp" }),
    signDownload: () => Promise.resolve("https://s.example/dl"),
    remove: () => { order.push("remove"); return Promise.resolve(true); },
    read: () => Promise.resolve(stored),
    write: () => { order.push("write"); return Promise.resolve(true); },
  };
  const deps: AttachDeps = {
    storage,
    rpc: (fn, args) => {
      calls.push([fn, args]);
      order.push(fn);
      if (fn === "asn_relay_attach_reject") return Promise.resolve({ data: opts.reject?.data ?? { ok: true }, error: opts.reject?.error ?? null });
      if (args.p_bytes === null) return Promise.resolve({ data: { status: "pending", path: "n/p.webp" }, error: null });
      if (opts.commitError && "p_stored_bytes" in args) return Promise.resolve({ data: null, error: opts.commitError });
      return Promise.resolve({ data: opts.commit ?? { ok: true }, error: null });
    },
  };
  return { deps, calls, order };
}

const commit = (deps: AttachDeps) => handleAttachAction(deps, { id: "N" }, "attach_commit", { id: ID });
const rejects = (calls: Call[]) => calls.filter(([fn]) => fn === "asn_relay_attach_reject").map(([, a]) => a);

async function logged(run: () => Promise<unknown>) {
  const lines: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { lines.push(a.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" ")); };
  try { await run(); } finally { console.error = orig; }
  return lines;
}

const OLD_COMMIT = { commitError: { code: "PGRST202", message: "Could not find the function" } };

Deno.test("#5957 照片帶拍攝資訊、後台還不認得清掉後的大小而退回：刪檔之後把那一筆作廢，不再佔額度", async () => {
  const f = fake(bytesOf(EXIF_GPS), OLD_COMMIT);
  let r: { status: number; body: Record<string, unknown> } | undefined;
  await logged(async () => { r = await commit(f.deps); });
  assertEquals([r?.status, r?.body.error], [400, "has_metadata"]);
  assertEquals(rejects(f.calls), [{ p_node: "N", p_id: ID }]);
  assertEquals(f.order.slice(-2), ["remove", "asn_relay_attach_reject"]);
});

Deno.test("#5957 內容不是 webp 被退回：一樣作廢那一筆", async () => {
  const f = fake(bytesOf(JPEG_GPS));
  let r: { status: number; body: Record<string, unknown> } | undefined;
  await logged(async () => { r = await commit(f.deps); });
  assertEquals([r?.status, r?.body.error], [400, "unsupported_type"]);
  assertEquals(rejects(f.calls), [{ p_node: "N", p_id: ID }]);
  assertEquals(f.order.slice(-2), ["remove", "asn_relay_attach_reject"]);
});

Deno.test("#5957 乾淨的照片、大小不符：不呼叫作廢（大小不符由後台自己作廢）", async () => {
  const ok = fake(bytesOf(PLAIN));
  assertEquals((await commit(ok.deps)).status, 200);
  assertEquals(rejects(ok.calls), []);
  const mismatch = fake(bytesOf(PLAIN), { commit: { error: "size_mismatch" } });
  assertEquals((await commit(mismatch.deps)).body.error, "size_mismatch");
  assertEquals(rejects(mismatch.calls), []);
});

Deno.test("#5957 後台還沒有作廢函式或作廢失敗：照樣回退回原因，並寫進 log", async () => {
  const missing = fake(bytesOf(EXIF_GPS), { ...OLD_COMMIT, reject: { error: { code: "PGRST202", message: "Could not find the function" } } });
  let r: { status: number; body: Record<string, unknown> } | undefined;
  const lines = await logged(async () => { r = await commit(missing.deps); });
  assertEquals([r?.status, r?.body.error], [400, "has_metadata"]);
  assertEquals(lines.includes("attach_reject rpc_missing"), true);
  const gone = fake(bytesOf(EXIF_GPS), OLD_COMMIT);
  const lines2 = await logged(async () => {
    assertEquals(await rejectAttachment({ rpc: () => Promise.resolve({ data: { error: "not_found" }, error: null }) }, "N", ID), false);
    assertEquals(await rejectAttachment(gone.deps, "N", ID), true);
  });
  assertEquals(lines2, ["attach_reject not_found"]);
});

Deno.test("#5957 作廢時連線斷了：照樣回退回原因，並寫進 log", async () => {
  const f = fake(bytesOf(EXIF_GPS), OLD_COMMIT);
  const rpc = f.deps.rpc;
  f.deps.rpc = (fn, args) => fn === "asn_relay_attach_reject" ? Promise.reject(new Error("connection reset")) : rpc(fn, args);
  let r: { status: number; body: Record<string, unknown> } | undefined;
  const lines = await logged(async () => { r = await commit(f.deps); });
  assertEquals([r?.status, r?.body.error], [400, "has_metadata"]);
  assertEquals(lines.some((l) => l.startsWith("attach_reject")), true);
});
