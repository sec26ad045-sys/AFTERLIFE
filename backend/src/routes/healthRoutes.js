import process from 'node:process'
import { Router } from 'express'

export function createHealthRoutes({
  store,
  scheduler,
  port,
  githubTokenConfigured = false,
}) {
  const router = Router()

  router.get('/health', async (req, res, next) => {
    try {
      const [projects, persistedScheduler] = await Promise.all([
        store.listProjects(),
        store.getSchedulerState(),
      ])

      res.json({
        status: 'ok',
        service: 'afterlife-monitoring-backend',
        port,
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
        githubTokenConfigured: Boolean(githubTokenConfigured),
        projectCount: projects.length,
        scheduler: {
          ...scheduler.getStatus(),
          ...persistedScheduler,
        },
      })
    } catch (error) {
      next(error)
    }
  })

  return router
}
