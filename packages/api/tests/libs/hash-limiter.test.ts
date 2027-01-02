import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { config } from '../../src/config'
import { ERROR_NAMES } from '../../src/libs/errors'
import { withHashingMemory } from '../../src/libs/hash-limiter'

describe('withHashingMemory', () => {
  const original = { ...config.argon2.concurrency }

  beforeEach(() => {
    config.argon2.concurrency.memoryBudget = 200
    config.argon2.concurrency.maxQueued = 3
  })

  afterEach(() => {
    Object.assign(config.argon2.concurrency, original)
  })

  /** A job that runs until it is released */
  function makeJob(memory: number) {
    const job = { started: false, release: () => {}, done: Promise.resolve() }
    const gate = new Promise<void>((resolve) => (job.release = resolve))
    job.done = withHashingMemory(memory, async () => {
      job.started = true
      await gate
    })
    return job
  }

  it('never lets running jobs exceed the memory budget', async () => {
    const jobs = [makeJob(100), makeJob(100), makeJob(100)]
    await Bun.sleep(1)
    expect(jobs.map((job) => job.started)).toEqual([true, true, false])

    jobs[0].release()
    await jobs[0].done
    await Bun.sleep(1)
    expect(jobs[2].started).toBe(true)

    jobs.forEach((job) => job.release())
    await Promise.all(jobs.map((job) => job.done))
  })

  it('runs a job larger than the whole budget alone', async () => {
    const small = makeJob(100)
    const huge = makeJob(1000)
    const next = makeJob(100)
    await Bun.sleep(1)
    expect([small.started, huge.started, next.started]).toEqual([
      true,
      false,
      false
    ])

    small.release()
    await small.done
    await Bun.sleep(1)
    expect([huge.started, next.started]).toEqual([true, false])

    huge.release()
    await huge.done
    await Bun.sleep(1)
    expect(next.started).toBe(true)
    next.release()
    await next.done
  })

  it('refuses new jobs when the queue is full, then recovers', async () => {
    const jobs = Array.from({ length: 5 }, () => makeJob(100))
    await expect(withHashingMemory(100, async () => {})).rejects.toMatchObject({
      name: ERROR_NAMES.BUSY
    })

    jobs.forEach((job) => job.release())
    await Promise.all(jobs.map((job) => job.done))
    expect(await withHashingMemory(100, async () => 'ok')).toBe('ok')
  })

  it('lets only a few of the jobs that run alone wait', async () => {
    config.argon2.concurrency.maxQueuedAlone = 1
    const jobs = [makeJob(1000), makeJob(1000)]
    await expect(withHashingMemory(1000, async () => {})).rejects.toMatchObject(
      { name: ERROR_NAMES.BUSY }
    )
    // Everyone else can still wait
    jobs.push(makeJob(100))

    jobs.forEach((job) => job.release())
    await Promise.all(jobs.map((job) => job.done))
    expect(await withHashingMemory(1000, async () => 'ok')).toBe('ok')
  })

  it('frees the memory of a job that fails', async () => {
    for (let i = 0; i < 5; i++) {
      await expect(
        withHashingMemory(200, async () => {
          throw new Error('boom')
        })
      ).rejects.toThrow('boom')
    }
    expect(await withHashingMemory(200, async () => 'ok')).toBe('ok')
  })
})
