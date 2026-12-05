import { Router } from 'express'
import { AppError } from '../services/monitoringService.js'

function ensurePlainObject(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object.', {
      code: 'VALIDATION_ERROR',
      statusCode: 400,
    })
  }
}

export function createProjectRoutes({ monitoringService }) {
  const router = Router()

  router.get('/projects', async (req, res, next) => {
    try {
      const projects = await monitoringService.listProjects()
      res.json({
        projects,
        count: projects.length,
      })
    } catch (error) {
      next(error)
    }
  })

  router.post('/projects', async (req, res, next) => {
    try {
      ensurePlainObject(req.body)
      const { name, url, inactivityThresholdDays } = req.body

      const project = await monitoringService.registerProject({
        name,
        url,
        inactivityThresholdDays,
      })

      res.status(201).json({ project })
    } catch (error) {
      next(error)
    }
  })

  router.get('/projects/:id', async (req, res, next) => {
    try {
      const result = await monitoringService.getProject(req.params.id)
      res.json(result)
    } catch (error) {
      next(error)
    }
  })

  router.delete('/projects/:id', async (req, res, next) => {
    try {
      const result = await monitoringService.deleteProject(req.params.id)
      res.json(result)
    } catch (error) {
      next(error)
    }
  })

  router.post('/projects/:id/heartbeat', async (req, res, next) => {
    try {
      if (req.body !== undefined) {
        ensurePlainObject(req.body)
      }
      const note = req.body?.note ?? null
      const project = await monitoringService.recordHeartbeat(req.params.id, { note })
      res.json({ project })
    } catch (error) {
      next(error)
    }
  })

  return router
}
