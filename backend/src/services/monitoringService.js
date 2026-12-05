import { GitHubServiceError } from './githubService.js'

const MS_PER_DAY = 24 * 60 * 60 * 1000

export const MONITORING_STATUS = {
  ACTIVE: 'ACTIVE',
  WARNING: 'WARNING',
  INACTIVE: 'INACTIVE',
  ERROR: 'ERROR',
}

export class AppError extends Error {
  constructor(message, { code = 'BAD_REQUEST', statusCode = 400, details = null } = {}) {
    super(message)
    this.name = 'AppError'
    this.code = code
    this.statusCode = statusCode
    this.details = details
  }
}

function pickLatestIsoTimestamp(candidates) {
  let latestMs = null
  let latestIso = null

  for (const value of candidates) {
    if (!value) continue
    const ms = Date.parse(value)
    if (Number.isFinite(ms) && (latestMs === null || ms > latestMs)) {
      latestMs = ms
      latestIso = new Date(ms).toISOString()
    }
  }

  return latestIso
}

function calculateElapsedDays(isoTimestamp, nowMs) {
  if (!isoTimestamp) {
    return null
  }

  const parsedMs = Date.parse(isoTimestamp)
  if (!Number.isFinite(parsedMs)) {
    return null
  }

  const elapsed = Math.max(0, (nowMs - parsedMs) / MS_PER_DAY)
  return Number(elapsed.toFixed(2))
}

/**
 * Evaluates monitoring status from separate GitHub activity and manual
 * maintainer heartbeat signals.
 *
 * Safety invariant: A GitHub API or network error ALWAYS results in ERROR and
 * is NEVER interpreted as inactivity.
 */
export function evaluateMonitoringState({
  githubSignal,
  maintainerHeartbeat,
  inactivityThresholdDays,
  warningThresholdRatio = 0.75,
  now = new Date(),
}) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now)
  const githubLastActivityAt = githubSignal?.lastActivityAt || null
  const maintainerLastHeartbeatAt = maintainerHeartbeat?.lastHeartbeatAt || null

  const effectiveLastActivityAt = pickLatestIsoTimestamp([
    githubLastActivityAt,
    maintainerLastHeartbeatAt,
  ])

  const githubInactivityDays = calculateElapsedDays(githubLastActivityAt, nowMs)
  const heartbeatInactivityDays = calculateElapsedDays(maintainerLastHeartbeatAt, nowMs)
  const inactivityDays = calculateElapsedDays(effectiveLastActivityAt, nowMs)

  if (githubSignal?.error) {
    return {
      status: MONITORING_STATUS.ERROR,
      effectiveLastActivityAt,
      inactivityDays,
      githubInactivityDays,
      heartbeatInactivityDays,
    }
  }

  if (inactivityDays === null) {
    return {
      status: MONITORING_STATUS.WARNING,
      effectiveLastActivityAt: null,
      inactivityDays: null,
      githubInactivityDays,
      heartbeatInactivityDays,
    }
  }

  const warningDays = inactivityThresholdDays * warningThresholdRatio

  let status = MONITORING_STATUS.ACTIVE
  if (inactivityDays >= inactivityThresholdDays) {
    status = MONITORING_STATUS.INACTIVE
  } else if (inactivityDays >= warningDays) {
    status = MONITORING_STATUS.WARNING
  }

  return {
    status,
    effectiveLastActivityAt,
    inactivityDays,
    githubInactivityDays,
    heartbeatInactivityDays,
  }
}

function serializeGitHubError(error, occurredAt) {
  if (error instanceof GitHubServiceError) {
    return {
      code: error.code,
      message: error.message,
      statusCode: error.statusCode ?? null,
      rateLimit: error.rateLimit ?? null,
      occurredAt,
    }
  }

  return {
    code: 'MONITORING_ERROR',
    message: error?.message || 'Unexpected error while checking GitHub repository.',
    statusCode: null,
    rateLimit: null,
    occurredAt,
  }
}

function mapRegistrationError(error) {
  if (error instanceof AppError) {
    return error
  }

  if (error instanceof GitHubServiceError) {
    if (error.code === 'INVALID_URL') {
      return new AppError(error.message, { code: error.code, statusCode: 400 })
    }
    if (error.code === 'NOT_FOUND') {
      return new AppError(error.message, { code: error.code, statusCode: 404 })
    }
    if (error.code === 'RATE_LIMITED') {
      return new AppError(error.message, { code: error.code, statusCode: 429 })
    }
    if (error.code === 'UNAUTHORIZED' || error.code === 'FORBIDDEN') {
      return new AppError(error.message, { code: error.code, statusCode: 502 })
    }
    return new AppError(error.message, { code: error.code, statusCode: 502 })
  }

  return new AppError(error?.message || 'Failed to register project.', {
    code: 'INTERNAL_ERROR',
    statusCode: 500,
  })
}

export function createMonitoringService({
  store,
  githubService,
  defaultInactivityDays = 90,
  warningThresholdRatio = 0.75,
  nowProvider = () => new Date(),
}) {
  if (!store || !githubService) {
    throw new Error('monitoringService requires both store and githubService')
  }

  function validateInactivityDays(value) {
    if (value === undefined || value === null || value === '') {
      return defaultInactivityDays
    }

    const parsed = Number(value)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 3650) {
      throw new AppError(
        'inactivityThresholdDays must be an integer between 1 and 3650.',
        { code: 'VALIDATION_ERROR', statusCode: 400 },
      )
    }

    return parsed
  }

  async function evaluateAndPersistCheck(project) {
    const now = nowProvider()
    const checkedAt = now.toISOString()

    try {
      const activity = await githubService.fetchRepositoryActivity({
        owner: project.owner,
        repo: project.repo,
        url: project.url,
      })

      const githubSignal = {
        repoInfo: activity.repoInfo,
        latestCommit: activity.latestCommit,
        latestEvent: activity.latestEvent,
        lastActivityAt: activity.lastActivityAt,
        lastCheckedAt: checkedAt,
        lastSuccessAt: checkedAt,
        rateLimit: activity.rateLimit || null,
        error: null,
      }

      const evaluation = evaluateMonitoringState({
        githubSignal,
        maintainerHeartbeat: project.maintainerHeartbeat,
        inactivityThresholdDays: project.inactivityThresholdDays,
        warningThresholdRatio,
        now,
      })

      const updated = await store.updateProject(project.id, {
        url: activity.canonicalUrl,
        owner: activity.owner,
        repo: activity.repo,
        status: evaluation.status,
        githubSignal,
        effectiveLastActivityAt: evaluation.effectiveLastActivityAt,
        inactivityDays: evaluation.inactivityDays,
        githubInactivityDays: evaluation.githubInactivityDays,
        heartbeatInactivityDays: evaluation.heartbeatInactivityDays,
      })

      await store.appendHistory({
        projectId: updated.id,
        projectName: updated.name,
        eventType: 'GITHUB_CHECK',
        status: updated.status,
        githubLastActivityAt: updated.githubSignal.lastActivityAt,
        maintainerLastHeartbeatAt: updated.maintainerHeartbeat.lastHeartbeatAt,
        effectiveLastActivityAt: updated.effectiveLastActivityAt,
        inactivityDays: updated.inactivityDays,
        message: `GitHub check completed (${updated.status})`,
        error: null,
        timestamp: checkedAt,
      })

      return { project: updated, ok: true }
    } catch (error) {
      const serializedError = serializeGitHubError(error, checkedAt)

      // Preserve previously known GitHub activity metadata and NEVER treat errors as inactivity.
      const githubSignal = {
        ...(project.githubSignal || {}),
        lastCheckedAt: checkedAt,
        error: serializedError,
      }

      const evaluation = evaluateMonitoringState({
        githubSignal,
        maintainerHeartbeat: project.maintainerHeartbeat,
        inactivityThresholdDays: project.inactivityThresholdDays,
        warningThresholdRatio,
        now,
      })

      const updated = await store.updateProject(project.id, {
        status: MONITORING_STATUS.ERROR,
        githubSignal,
        effectiveLastActivityAt: evaluation.effectiveLastActivityAt,
        inactivityDays: evaluation.inactivityDays,
        githubInactivityDays: evaluation.githubInactivityDays,
        heartbeatInactivityDays: evaluation.heartbeatInactivityDays,
      })

      await store.appendHistory({
        projectId: updated.id,
        projectName: updated.name,
        eventType: 'CHECK_ERROR',
        status: MONITORING_STATUS.ERROR,
        githubLastActivityAt: updated.githubSignal.lastActivityAt,
        maintainerLastHeartbeatAt: updated.maintainerHeartbeat.lastHeartbeatAt,
        effectiveLastActivityAt: updated.effectiveLastActivityAt,
        inactivityDays: updated.inactivityDays,
        message: `GitHub check failed: ${serializedError.message}`,
        error: serializedError,
        timestamp: checkedAt,
      })

      return { project: updated, ok: false, error: serializedError }
    }
  }

  return {
    async listProjects() {
      return store.listProjects()
    },

    async getProject(projectId) {
      const project = await store.getProjectById(projectId)
      if (!project) {
        throw new AppError('Project not found.', { code: 'NOT_FOUND', statusCode: 404 })
      }
      const history = await store.getHistory({ projectId, limit: 25 })
      return { project, history }
    },

    async registerProject({ name, url, inactivityThresholdDays }) {
      const trimmedName = typeof name === 'string' ? name.trim() : ''
      if (!trimmedName) {
        throw new AppError('Project name is required.', {
          code: 'VALIDATION_ERROR',
          statusCode: 400,
        })
      }

      if (trimmedName.length > 120) {
        throw new AppError('Project name must be 120 characters or fewer.', {
          code: 'VALIDATION_ERROR',
          statusCode: 400,
        })
      }

      let parsedUrl
      try {
        parsedUrl = githubService.parseGitHubUrl(url)
      } catch (error) {
        throw mapRegistrationError(error)
      }

      const existing = await store.findProjectByRepo(parsedUrl.owner, parsedUrl.repo)
      if (existing) {
        throw new AppError(
          `Repository ${parsedUrl.owner}/${parsedUrl.repo} is already registered.`,
          { code: 'CONFLICT', statusCode: 409 },
        )
      }

      const thresholdDays = validateInactivityDays(inactivityThresholdDays)

      let activity
      try {
        activity = await githubService.fetchRepositoryActivity({
          owner: parsedUrl.owner,
          repo: parsedUrl.repo,
          url: parsedUrl.canonicalUrl,
        })
      } catch (error) {
        throw mapRegistrationError(error)
      }

      const now = nowProvider()
      const checkedAt = now.toISOString()

      const githubSignal = {
        repoInfo: activity.repoInfo,
        latestCommit: activity.latestCommit,
        latestEvent: activity.latestEvent,
        lastActivityAt: activity.lastActivityAt,
        lastCheckedAt: checkedAt,
        lastSuccessAt: checkedAt,
        rateLimit: activity.rateLimit || null,
        error: null,
      }

      const maintainerHeartbeat = {
        lastHeartbeatAt: null,
        note: null,
        totalHeartbeats: 0,
      }

      const evaluation = evaluateMonitoringState({
        githubSignal,
        maintainerHeartbeat,
        inactivityThresholdDays: thresholdDays,
        warningThresholdRatio,
        now,
      })

      const project = await store.createProject({
        name: trimmedName,
        url: activity.canonicalUrl,
        owner: activity.owner,
        repo: activity.repo,
        inactivityThresholdDays: thresholdDays,
        status: evaluation.status,
        githubSignal,
        maintainerHeartbeat,
        effectiveLastActivityAt: evaluation.effectiveLastActivityAt,
        inactivityDays: evaluation.inactivityDays,
      })

      const enriched = await store.updateProject(project.id, {
        githubInactivityDays: evaluation.githubInactivityDays,
        heartbeatInactivityDays: evaluation.heartbeatInactivityDays,
      })

      await store.appendHistory({
        projectId: enriched.id,
        projectName: enriched.name,
        eventType: 'PROJECT_REGISTERED',
        status: enriched.status,
        githubLastActivityAt: enriched.githubSignal.lastActivityAt,
        maintainerLastHeartbeatAt: null,
        effectiveLastActivityAt: enriched.effectiveLastActivityAt,
        inactivityDays: enriched.inactivityDays,
        message: `Registered ${enriched.owner}/${enriched.repo} for monitoring (${enriched.status})`,
        error: null,
        timestamp: checkedAt,
      })

      return enriched
    },

    async deleteProject(projectId) {
      const deleted = await store.deleteProject(projectId)
      if (!deleted) {
        throw new AppError('Project not found.', { code: 'NOT_FOUND', statusCode: 404 })
      }
      return { deleted: true, id: projectId }
    },

    async recordHeartbeat(projectId, { note = null } = {}) {
      const existing = await store.getProjectById(projectId)
      if (!existing) {
        throw new AppError('Project not found.', { code: 'NOT_FOUND', statusCode: 404 })
      }

      let cleanNote = null
      if (note !== undefined && note !== null) {
        if (typeof note !== 'string') {
          throw new AppError('Heartbeat note must be a string.', {
            code: 'VALIDATION_ERROR',
            statusCode: 400,
          })
        }
        const trimmed = note.trim()
        if (trimmed.length > 500) {
          throw new AppError('Heartbeat note must be 500 characters or fewer.', {
            code: 'VALIDATION_ERROR',
            statusCode: 400,
          })
        }
        cleanNote = trimmed || null
      }

      const now = nowProvider()
      const timestamp = now.toISOString()

      const withHeartbeat = await store.recordMaintainerHeartbeat(projectId, {
        timestamp,
        note: cleanNote,
      })

      const evaluation = evaluateMonitoringState({
        githubSignal: withHeartbeat.githubSignal,
        maintainerHeartbeat: withHeartbeat.maintainerHeartbeat,
        inactivityThresholdDays: withHeartbeat.inactivityThresholdDays,
        warningThresholdRatio,
        now,
      })

      const updated = await store.updateProject(projectId, {
        status: evaluation.status,
        effectiveLastActivityAt: evaluation.effectiveLastActivityAt,
        inactivityDays: evaluation.inactivityDays,
        githubInactivityDays: evaluation.githubInactivityDays,
        heartbeatInactivityDays: evaluation.heartbeatInactivityDays,
      })

      await store.appendHistory({
        projectId: updated.id,
        projectName: updated.name,
        eventType: 'MANUAL_HEARTBEAT',
        status: updated.status,
        githubLastActivityAt: updated.githubSignal?.lastActivityAt || null,
        maintainerLastHeartbeatAt: updated.maintainerHeartbeat.lastHeartbeatAt,
        effectiveLastActivityAt: updated.effectiveLastActivityAt,
        inactivityDays: updated.inactivityDays,
        message: cleanNote
          ? `Manual maintainer heartbeat recorded: ${cleanNote}`
          : 'Manual maintainer heartbeat recorded',
        error: updated.githubSignal?.error || null,
        timestamp,
      })

      return updated
    },

    async checkProject(projectId) {
      const project = await store.getProjectById(projectId)
      if (!project) {
        throw new AppError('Project not found.', { code: 'NOT_FOUND', statusCode: 404 })
      }

      return evaluateAndPersistCheck(project)
    },

    async checkAllProjects() {
      const startedAtMs = Date.now()
      const projects = await store.listProjects()
      const results = []

      for (const project of projects) {
        const result = await evaluateAndPersistCheck(project)
        results.push(result)
      }

      const finishedAt = nowProvider().toISOString()
      const durationMs = Date.now() - startedAtMs

      const counts = {
        total: results.length,
        active: 0,
        warning: 0,
        inactive: 0,
        error: 0,
      }

      let hadError = false
      for (const item of results) {
        if (!item.ok) {
          hadError = true
        }
        const statusKey = item.project.status.toLowerCase()
        if (statusKey in counts) {
          counts[statusKey] += 1
        }
      }

      let sweepStatus = 'SUCCESS'
      if (hadError && counts.error === results.length && results.length > 0) {
        sweepStatus = 'ERROR'
      } else if (hadError) {
        sweepStatus = 'PARTIAL_ERROR'
      }

      const currentScheduler = await store.getSchedulerState()
      const scheduler = await store.updateSchedulerState({
        lastSweepAt: finishedAt,
        lastSweepDurationMs: durationMs,
        lastSweepStatus: sweepStatus,
        totalSweeps: (currentScheduler.totalSweeps || 0) + 1,
      })

      return {
        checkedAt: finishedAt,
        durationMs,
        sweepStatus,
        counts,
        scheduler,
        projects: results.map((r) => r.project),
      }
    },

    async getSummary({ historyLimit = 20 } = {}) {
      const [projects, scheduler, recentHistory] = await Promise.all([
        store.listProjects(),
        store.getSchedulerState(),
        store.getHistory({ limit: historyLimit }),
      ])

      const counts = {
        total: projects.length,
        active: 0,
        warning: 0,
        inactive: 0,
        error: 0,
      }

      let projectsWithManualHeartbeat = 0
      let projectsWithGitHubActivity = 0

      for (const project of projects) {
        const statusKey = (project.status || '').toLowerCase()
        if (statusKey in counts) {
          counts[statusKey] += 1
        }
        if (project.maintainerHeartbeat?.lastHeartbeatAt) {
          projectsWithManualHeartbeat += 1
        }
        if (project.githubSignal?.lastActivityAt) {
          projectsWithGitHubActivity += 1
        }
      }

      return {
        counts,
        signals: {
          projectsWithGitHubActivity,
          projectsWithManualHeartbeat,
        },
        scheduler,
        recentHistory,
      }
    },
  }
}
