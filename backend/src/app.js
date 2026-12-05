import cors from 'cors'
import express from 'express'
import { createHealthRoutes } from './routes/healthRoutes.js'
import { createMonitoringRoutes } from './routes/monitoringRoutes.js'
import { createProjectRoutes } from './routes/projectRoutes.js'
import { AppError } from './services/monitoringService.js'

export function createApp({
  store,
  monitoringService,
  scheduler,
  corsOrigin = 'http://localhost:5173',
  port = 5000,
  githubTokenConfigured = false,
}) {
  const app = express()

  app.use(
    cors({
      origin: corsOrigin,
    }),
  )
  app.use(express.json({ limit: '100kb' }))

  app.use(
    '/api',
    createHealthRoutes({
      store,
      scheduler,
      port,
      githubTokenConfigured,
    }),
  )
  app.use('/api', createProjectRoutes({ monitoringService }))
  app.use('/api', createMonitoringRoutes({ monitoringService, scheduler }))

  app.use((req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: `Route ${req.method} ${req.originalUrl} not found.`,
      },
    })
  })

  app.use((err, req, res, next) => {
    if (res.headersSent) {
      return next(err)
    }

    if (err instanceof SyntaxError && err.type === 'entity.parse.failed') {
      return res.status(400).json({
        error: {
          code: 'INVALID_JSON',
          message: 'Malformed JSON request body.',
        },
      })
    }

    if (err instanceof AppError) {
      return res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      })
    }

    console.error('[express] Unhandled error:', err)
    return res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected internal error occurred.',
      },
    })
  })

  return app
}
