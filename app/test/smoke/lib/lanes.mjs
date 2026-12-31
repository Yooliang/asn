export const runLanes = async ({ lanes, jobs, open, work, onError, alive = () => true }) => {
  const queue = [...jobs]
  const oneLane = () => open(async lane => {
    while (queue.length) {
      const job = queue.shift()
      try { await work(lane, job) } catch (e) { onError(new Error(`${job.name ?? job}：${e.message}`)) }
      if (!alive(lane)) throw new Error('有一個瀏覽器中途關掉了，剩下的由別的做')
    }
  })
  await Promise.all(Array.from({ length: Math.min(lanes, jobs.length) }, async () => { try { await oneLane() } catch (e) { onError(e) } }))
  if (queue.length) onError(new Error(`還有 ${queue.length} 項沒有做到`))
}

export const shareOf = (count, part, parts) => [...Array(count).keys()].filter(i => i % parts === part)
