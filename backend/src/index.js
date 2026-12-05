import process from 'node:process'
import { createApp } from './app.js'
import { config } from './config/env.js'
import { createMonitorScheduler } from './jobs/monitorScheduler.js'
import { createGitHubService } from './services/githubService.js'
import { createMonitoringService } from './services/monitoringService.js'
import { createMonitoringStore } from './store/monitoringStore.js'

async function startServer() {
  const store = createMonitoringStore({
    filePath: config.dataFilePath,
    maxHistoryPerProject: config.maxHistoryPerProject,
  })
  await store.init()

  const githubService = createGitHubService({
    baseUrl: config.githubApiBaseUrl,
    token: config.githubToken,
    timeoutMs: config.githubRequestTimeoutMs,
  })

  const monitoringService = createMonitoringService({
    store,
    githubService,
    defaultInactivityDays: config.defaultInactivityDays,
    warningThresholdRatio: config.warningThresholdRatio,
  })

  const scheduler = createMonitorScheduler({
    monitoringService,
    schedule: config.monitorCronSchedule,
    enabled: config.enableScheduler,
  })

  const app = createApp({
    store,
    monitoringService,
    scheduler,
    corsOrigin: config.corsOrigin,
    port: config.port,
    githubTokenConfigured: Boolean(config.githubToken),
  })

  const server = app.listen(config.port, () => {
    console.log(
      `[afterlife-backend] Listening on http://localhost:${config.port} (scheduler=${config.enableScheduler ? config.monitorCronSchedule : 'disabled'})`,
    )
    scheduler.start()
  })

  const shutdown = (signal) => {
    console.log(`[afterlife-backend] Received ${signal}, shutting down gracefully...`)
    scheduler.stop()
    server.close(() => {
      process.exit(0)
    })
  }

  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}

startServer().catch((error) => {
  console.error('[afterlife-backend] Failed to start server:', error)
  process.exit(1)
})
