import cron from 'node-cron'

/**
 * Schedules periodic monitoring sweeps using node-cron with built-in
 * overlap protection so concurrent ticks never run duplicate sweeps.
 */
export function createMonitorScheduler({
  monitoringService,
  schedule = '*/15 * * * *',
  enabled = true,
  cronImpl = cron,
  logger = console,
}) {
  if (!monitoringService) {
    throw new Error('monitorScheduler requires a monitoringService')
  }

  if (!cronImpl.validate(schedule)) {
    throw new Error(`Invalid cron expression for monitorScheduler: "${schedule}"`)
  }

  let task = null
  let isRunning = false
  let started = false
  let skippedTicks = 0
  let lastRunAt = null
  let lastError = null

  async function executeSweep() {
    if (isRunning) {
      skippedTicks += 1
      logger.warn?.(
        `[monitorScheduler] Skipping scheduled sweep because a previous sweep is still running (skipped=${skippedTicks}).`,
      )
      return { skipped: true }
    }

    isRunning = true
    lastError = null

    try {
      const result = await monitoringService.checkAllProjects()
      lastRunAt = result.checkedAt
      return { skipped: false, result }
    } catch (error) {
      lastError = error?.message || 'Unknown scheduler sweep error'
      logger.error?.('[monitorScheduler] Scheduled sweep failed:', error)
      return { skipped: false, error: lastError }
    } finally {
      isRunning = false
    }
  }

  return {
    start() {
      if (!enabled) {
        return false
      }
      if (started && task) {
        return true
      }

      task = cronImpl.schedule(schedule, () => {
        void executeSweep()
      })
      started = true
      return true
    },

    stop() {
      if (task) {
        task.stop()
        if (typeof task.destroy === 'function') {
          task.destroy()
        }
        task = null
      }
      started = false
    },

    runNow() {
      return executeSweep()
    },

    getStatus() {
      return {
        enabled,
        schedule,
        active: started,
        isRunning,
        skippedTicks,
        lastRunAt,
        lastError,
      }
    },
  }
}
