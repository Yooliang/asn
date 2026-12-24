import { readPair } from "./explore_image.ts";

export const IMAGE_ACTION = "explore_image_add";

type Reply = { status: number; body: unknown };
type Run = (action: string, args: unknown) => Promise<{ data: unknown } | Reply>;
export type PutImage = (name: string, bytes: Uint8Array, mime: string) => Promise<boolean>;

export async function addImage(run: Run, put: PutImage, refused: Reply, args: unknown): Promise<{ data: unknown } | Reply> {
  const me = await run("me", {});
  if ("status" in me) return me;
  const actions = (me.data as { result?: { actions?: unknown } } | null)?.result?.actions;
  if (!Array.isArray(actions) || !actions.includes(IMAGE_ACTION)) return refused;
  const pair = await readPair(args);
  if ("problem" in pair) return { status: 400, body: { error: pair.problem } };
  const saved = await Promise.all(pair.files.map((f) => put(f.name, f.bytes, pair.mime)));
  if (saved.includes(false)) return { status: 500, body: { error: "image_not_saved" } };
  return await run(IMAGE_ACTION, pair.args);
}
