import assert from 'node:assert/strict'
import test from 'node:test'
import { createMonitorScheduler } from '../src/jobs/monitorScheduler.js'

test('monitorScheduler validates cron expressions and manages start/stop lifecycle', () => {
  const fakeMonitoringService = {
    async checkAllProjects() {
      return { checkedAt: '2026-12-05T00:00:00.000Z', counts: { total: 0 } }
    },
  }

  assert.throws(
    () =>
      createMonitorScheduler({
        monitoringService: fakeMonitoringService,
        schedule: 'not-a-cron',
      }),
    /Invalid cron expression/,
  )

  const scheduler = createMonitorScheduler({
    monitoringService: fakeMonitoringService,
    schedule: '*/15 * * * *',
    enabled: true,
  })

  assert.equal(scheduler.getStatus().active, false)
  assert.equal(scheduler.start(), true)
  assert.equal(scheduler.getStatus().active, true)
  scheduler.stop()
  assert.equal(scheduler.getStatus().active, false)
})

test('monitorScheduler skips overlapping sweeps while one is already running', async () => {
  let releaseSweep
  let sweepCalls = 0

  const slowMonitoringService = {
    async checkAllProjects() {
      sweepCalls += 1
      await new Promise((resolve) => {
        releaseSweep = resolve
      })
      return { checkedAt: '2026-12-05T00:00:00.000Z', counts: { total: 0 } }
    },
  }

  const scheduler = createMonitorScheduler({
    monitoringService: slowMonitoringService,
    schedule: '*/15 * * * *',
    logger: { warn() {}, error() {} },
  })

  const firstRunPromise = scheduler.runNow()
  assert.equal(scheduler.getStatus().isRunning, true)

  const overlappingRun = await scheduler.runNow()
  assert.equal(overlappingRun.skipped, true)
  assert.equal(scheduler.getStatus().skippedTicks, 1)
  assert.equal(sweepCalls, 1)

  releaseSweep()
  const firstRun = await firstRunPromise
  assert.equal(firstRun.skipped, false)
  assert.equal(scheduler.getStatus().isRunning, false)
  assert.equal(scheduler.getStatus().lastRunAt, '2026-12-05T00:00:00.000Z')
})
