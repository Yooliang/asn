export const runLanes = async ({ lanes, jobs, open, work, onError }) => {
  const queue = [...jobs]
  const oneLane = () => open(async lane => { while (queue.length) await work(lane, queue.shift()) })
  await Promise.all(Array.from({ length: Math.min(lanes, jobs.length) }, async () => { try { await oneLane() } catch (e) { onError(e) } }))
  if (queue.length) onError(new Error(`還有 ${queue.length} 項沒有做到`))
}
