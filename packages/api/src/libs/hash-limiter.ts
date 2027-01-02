// Bounds the memory used by concurrent Argon2 hashing
import { config } from '../config'
import { createBusyError } from './errors'

let memoryInUse = 0 // KiB
const queue: { memory: number; runsAlone: boolean; start: () => void }[] = []

/** Start waiting jobs in order, as long as the next one fits in the budget */
function startQueued() {
  const { memoryBudget } = config.argon2.concurrency
  while (queue.length > 0 && memoryInUse + queue[0].memory <= memoryBudget) {
    const job = queue.shift()!
    memoryInUse += job.memory
    job.start()
  }
}

/**
 * Run a hashing job once enough of the memory budget is free
 * @param memoryCost - Argon2 memory cost of the job, in KiB. More than the
 *   whole budget counts as the whole budget, so the job runs alone.
 * @param job - The hashing work
 * @throws ServerBusyError if too many jobs are already waiting
 */
export async function withHashingMemory<T>(
  memoryCost: number,
  job: () => Promise<T>
): Promise<T> {
  const { memoryBudget, maxQueued, maxQueuedAlone } = config.argon2.concurrency
  const memory = Math.min(memoryCost, memoryBudget)
  const runsAlone = memoryCost > memoryBudget

  const mustWait = queue.length > 0 || memoryInUse + memory > memoryBudget
  const isFull =
    queue.length >= maxQueued ||
    (runsAlone &&
      queue.filter((waiting) => waiting.runsAlone).length >= maxQueuedAlone)
  if (mustWait && isFull) {
    throw createBusyError()
  }

  await new Promise<void>((start) => {
    queue.push({ memory, runsAlone, start })
    startQueued()
  })

  try {
    return await job()
  } finally {
    memoryInUse -= memory
    startQueued()
  }
}
