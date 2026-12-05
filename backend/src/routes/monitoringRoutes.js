import { Router } from 'express'
import { AppError } from '../services/monitoringService.js'

export function createMonitoringRoutes({ monitoringService, scheduler }) {
  const router = Router()

  router.post('/monitoring/check', async (req, res, next) => {
    try {
      if (req.body !== undefined && (typeof req.body !== 'object' || Array.isArray(req.body))) {
        throw new AppError('Request body must be a JSON object.', {
          code: 'VALIDATION_ERROR',
          statusCode: 400,
        })
      }

      const projectId = req.body?.projectId || req.query?.projectId

      if (projectId) {
        if (typeof projectId !== 'string' || !projectId.trim()) {
          throw new AppError('projectId must be a non-empty string.', {
            code: 'VALIDATION_ERROR',
            statusCode: 400,
          })
        }

        const result = await monitoringService.checkProject(projectId.trim())
        return res.json({
          mode: 'single',
          ok: result.ok,
          project: result.project,
          error: result.error || null,
        })
      }

      if (scheduler) {
        const sweep = await scheduler.runNow()
        if (sweep.skipped) {
          throw new AppError('A monitoring sweep is already in progress.', {
            code: 'CHECK_IN_PROGRESS',
            statusCode: 409,
          })
        }
        if (sweep.error) {
          throw new AppError(sweep.error, {
            code: 'MONITORING_SWEEP_FAILED',
            statusCode: 500,
          })
        }
        return res.json({
          mode: 'all',
          ...sweep.result,
        })
      }

      const result = await monitoringService.checkAllProjects()
      return res.json({
        mode: 'all',
        ...result,
      })
    } catch (error) {
      next(error)
    }
  })

  router.get('/monitoring/summary', async (req, res, next) => {
    try {
      let historyLimit = 20
      if (req.query?.limit !== undefined) {
        const parsed = Number(req.query.limit)
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
          throw new AppError('limit query parameter must be an integer between 1 and 200.', {
            code: 'VALIDATION_ERROR',
            statusCode: 400,
          })
        }
        historyLimit = parsed
      }

      const summary = await monitoringService.getSummary({ historyLimit })
      res.json({
        ...summary,
        schedulerStatus: scheduler ? scheduler.getStatus() : null,
      })
    } catch (error) {
      next(error)
    }
  })

  return router
}
