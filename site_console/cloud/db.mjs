export const DB_WAIT_MS = 20_000;

function within(promise, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`資料庫太久沒回應：${what}`)), DB_WAIT_MS);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

export function createDb(database) {
  const at = (path) => database.ref(path);
  return {
    get: async (path) => (await within(at(path).get(), `讀 ${path}`)).val(),
    set: (path, value) => within(at(path).set(value), `寫 ${path}`),
    update: (path, values) => within(at(path).update(values), `更新 ${path}`),

    async swap(path, fn) {
      let changed = false;
      const { committed } = await within(
        at(path).transaction(
          (held) => {
            const next = fn(held);
            changed = next !== undefined;
            if (changed) return next;
            return held === null ? null : undefined;
          },
          undefined,
          false,
        ),
        `改 ${path}`,
      );
      return committed && changed;
    },
  };
}
