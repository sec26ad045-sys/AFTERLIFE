import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

const DEFAULT_STORE_STATE = {
  version: 1,
  projects: [],
  history: [],
  scheduler: {
    lastSweepAt: null,
    lastSweepDurationMs: null,
    lastSweepStatus: 'IDLE',
    totalSweeps: 0,
  },
}

function createInitialState() {
  return structuredClone(DEFAULT_STORE_STATE)
}

function normalizeState(raw) {
  const base = createInitialState()
  if (!raw || typeof raw !== 'object') {
    return base
  }

  return {
    version: typeof raw.version === 'number' ? raw.version : 1,
    projects: Array.isArray(raw.projects) ? raw.projects : [],
    history: Array.isArray(raw.history) ? raw.history : [],
    scheduler: {
      ...base.scheduler,
      ...(raw.scheduler && typeof raw.scheduler === 'object' ? raw.scheduler : {}),
    },
  }
}

/**
 * Creates an atomic, serialized JSON-backed store for AFTERLIFE monitoring data.
 * Designed so GitHub repository activity and manual maintainer heartbeats are
 * persisted as separate signals alongside timestamped monitoring history.
 */
export function createMonitoringStore({
  filePath,
  maxHistoryPerProject = 100,
}) {
  if (!filePath) {
    throw new Error('monitoringStore requires a filePath')
  }

  let state = null
  let mutationQueue = Promise.resolve()

  async function ensureLoaded() {
    if (state !== null) {
      return state
    }

    await fs.mkdir(path.dirname(filePath), { recursive: true })

    try {
      const content = await fs.readFile(filePath, 'utf8')
      state = normalizeState(JSON.parse(content))
    } catch (error) {
      if (error.code === 'ENOENT') {
        state = createInitialState()
        await persistState(state)
      } else {
        throw new Error(`Failed to load monitoring store at ${filePath}: ${error.message}`, {
          cause: error,
        })
      }
    }

    return state
  }

  async function persistState(nextState) {
    const dir = path.dirname(filePath)
    await fs.mkdir(dir, { recursive: true })

    const tempPath = `${filePath}.${crypto.randomUUID()}.tmp`
    const payload = JSON.stringify(nextState, null, 2)
    await fs.writeFile(tempPath, payload, 'utf8')
    await fs.rename(tempPath, filePath)
  }

  function runSerialized(task) {
    const execution = mutationQueue.then(async () => {
      await ensureLoaded()
      return task()
    })

    // Keep the queue alive even if a single operation rejects.
    mutationQueue = execution.catch(() => {})
    return execution
  }

  function trimHistory(history, projectId) {
    let projectCount = 0
    const kept = []

    for (let i = history.length - 1; i >= 0; i -= 1) {
      const entry = history[i]
      if (entry.projectId === projectId) {
        projectCount += 1
        if (projectCount > maxHistoryPerProject) {
          continue
        }
      }
      kept.push(entry)
    }

    kept.reverse()
    return kept
  }

  return {
    filePath,

    async init() {
      return runSerialized(async () => structuredClone(state))
    },

    async listProjects() {
      return runSerialized(async () => structuredClone(state.projects))
    },

    async getProjectById(id) {
      return runSerialized(async () => {
        const found = state.projects.find((project) => project.id === id)
        return found ? structuredClone(found) : null
      })
    },

    async findProjectByRepo(owner, repo) {
      const normalizedOwner = owner.toLowerCase()
      const normalizedRepo = repo.toLowerCase()

      return runSerialized(async () => {
        const found = state.projects.find(
          (project) =>
            project.owner.toLowerCase() === normalizedOwner &&
            project.repo.toLowerCase() === normalizedRepo,
        )
        return found ? structuredClone(found) : null
      })
    },

    async createProject({
      name,
      url,
      owner,
      repo,
      inactivityThresholdDays,
      status = 'ACTIVE',
      githubSignal = null,
      maintainerHeartbeat = null,
      effectiveLastActivityAt = null,
      inactivityDays = null,
    }) {
      return runSerialized(async () => {
        const now = new Date().toISOString()
        const project = {
          id: crypto.randomUUID(),
          name,
          url,
          owner,
          repo,
          inactivityThresholdDays,
          status,
          githubSignal: githubSignal ?? {
            repoInfo: null,
            latestCommit: null,
            latestEvent: null,
            lastActivityAt: null,
            lastCheckedAt: null,
            lastSuccessAt: null,
            error: null,
          },
          maintainerHeartbeat: maintainerHeartbeat ?? {
            lastHeartbeatAt: null,
            note: null,
            totalHeartbeats: 0,
          },
          effectiveLastActivityAt,
          inactivityDays,
          createdAt: now,
          updatedAt: now,
        }

        state.projects.push(project)
        await persistState(state)
        return structuredClone(project)
      })
    },

    async updateProject(id, updater) {
      return runSerialized(async () => {
        const index = state.projects.findIndex((project) => project.id === id)
        if (index === -1) {
          return null
        }

        const current = structuredClone(state.projects[index])
        const patch = typeof updater === 'function' ? updater(current) : updater
        const updated = {
          ...current,
          ...patch,
          id: current.id,
          createdAt: current.createdAt,
          updatedAt: new Date().toISOString(),
        }

        state.projects[index] = updated
        await persistState(state)
        return structuredClone(updated)
      })
    },

    async deleteProject(id) {
      return runSerialized(async () => {
        const index = state.projects.findIndex((project) => project.id === id)
        if (index === -1) {
          return false
        }

        state.projects.splice(index, 1)
        state.history = state.history.filter((entry) => entry.projectId !== id)
        await persistState(state)
        return true
      })
    },

    async recordMaintainerHeartbeat(id, { timestamp = new Date().toISOString(), note = null } = {}) {
      return runSerialized(async () => {
        const index = state.projects.findIndex((project) => project.id === id)
        if (index === -1) {
          return null
        }

        const current = state.projects[index]
        const prevCount = current.maintainerHeartbeat?.totalHeartbeats || 0
        const updated = {
          ...current,
          maintainerHeartbeat: {
            lastHeartbeatAt: timestamp,
            note,
            totalHeartbeats: prevCount + 1,
          },
          updatedAt: new Date().toISOString(),
        }

        state.projects[index] = updated
        await persistState(state)
        return structuredClone(updated)
      })
    },

    async appendHistory(entry) {
      return runSerialized(async () => {
        const record = {
          id: crypto.randomUUID(),
          timestamp: entry.timestamp || new Date().toISOString(),
          ...entry,
        }

        state.history.push(record)
        if (record.projectId) {
          state.history = trimHistory(state.history, record.projectId)
        }

        await persistState(state)
        return structuredClone(record)
      })
    },

    async getHistory({ projectId = null, limit = 50 } = {}) {
      return runSerialized(async () => {
        const filtered = projectId
          ? state.history.filter((entry) => entry.projectId === projectId)
          : state.history

        const sliced = filtered.slice(-Math.max(1, limit)).reverse()
        return structuredClone(sliced)
      })
    },

    async getSchedulerState() {
      return runSerialized(async () => structuredClone(state.scheduler))
    },

    async updateSchedulerState(patch) {
      return runSerialized(async () => {
        state.scheduler = {
          ...state.scheduler,
          ...patch,
        }
        await persistState(state)
        return structuredClone(state.scheduler)
      })
    },
  }
}
