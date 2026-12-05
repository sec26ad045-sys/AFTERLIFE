import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { GitHubServiceError } from '../src/services/githubService.js'
import {
  createMonitoringService,
  evaluateMonitoringState,
  MONITORING_STATUS,
} from '../src/services/monitoringService.js'
import { createMonitoringStore } from '../src/store/monitoringStore.js'

const NOW = new Date('2026-12-05T00:00:00.000Z')

async function setupService({ fetchRepositoryActivity, nowProvider = () => NOW } = {}) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'afterlife-svc-'))
  const store = createMonitoringStore({
    filePath: path.join(tempDir, 'monitoring-store.json'),
  })
  await store.init()

  const githubService = {
    parseGitHubUrl(url) {
      const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/?$/.exec((url || '').trim())
      if (!match) {
        throw new GitHubServiceError('Invalid GitHub URL', { code: 'INVALID_URL' })
      }
      return {
        owner: match[1],
        repo: match[2],
        canonicalUrl: `https://github.com/${match[1]}/${match[2]}`,
      }
    },
    fetchRepositoryActivity,
  }

  const monitoringService = createMonitoringService({
    store,
    githubService,
    defaultInactivityDays: 90,
    warningThresholdRatio: 0.75,
    nowProvider,
  })

  return {
    tempDir,
    store,
    monitoringService,
    cleanup: () => fs.rm(tempDir, { recursive: true, force: true }),
  }
}

test('evaluateMonitoringState computes ACTIVE, WARNING, INACTIVE, and ERROR states accurately', () => {
  // 10 days old -> ACTIVE (threshold 90, warning at 67.5)
  const active = evaluateMonitoringState({
    githubSignal: { lastActivityAt: '2026-11-25T00:00:00.000Z', error: null },
    maintainerHeartbeat: { lastHeartbeatAt: null },
    inactivityThresholdDays: 90,
    now: NOW,
  })
  assert.equal(active.status, MONITORING_STATUS.ACTIVE)
  assert.equal(active.inactivityDays, 10)

  // 70 days old -> WARNING
  const warning = evaluateMonitoringState({
    githubSignal: { lastActivityAt: '2026-09-26T00:00:00.000Z', error: null },
    maintainerHeartbeat: { lastHeartbeatAt: null },
    inactivityThresholdDays: 90,
    now: NOW,
  })
  assert.equal(warning.status, MONITORING_STATUS.WARNING)
  assert.equal(warning.inactivityDays, 70)

  // 100 days old -> INACTIVE
  const inactive = evaluateMonitoringState({
    githubSignal: { lastActivityAt: '2026-08-27T00:00:00.000Z', error: null },
    maintainerHeartbeat: { lastHeartbeatAt: null },
    inactivityThresholdDays: 90,
    now: NOW,
  })
  assert.equal(inactive.status, MONITORING_STATUS.INACTIVE)
  assert.equal(inactive.inactivityDays, 100)

  // GitHub error present even with old activity -> ERROR (never INACTIVE)
  const errorState = evaluateMonitoringState({
    githubSignal: {
      lastActivityAt: '2025-01-01T00:00:00.000Z',
      error: { code: 'NETWORK_ERROR', message: 'timeout' },
    },
    maintainerHeartbeat: { lastHeartbeatAt: null },
    inactivityThresholdDays: 90,
    now: NOW,
  })
  assert.equal(errorState.status, MONITORING_STATUS.ERROR)
})

test('evaluateMonitoringState keeps GitHub activity and manual heartbeat as separate signals', () => {
  const result = evaluateMonitoringState({
    githubSignal: { lastActivityAt: '2026-06-01T00:00:00.000Z', error: null }, // > 180 days ago
    maintainerHeartbeat: { lastHeartbeatAt: '2026-12-03T00:00:00.000Z' }, // 2 days ago
    inactivityThresholdDays: 90,
    now: NOW,
  })

  assert.equal(result.status, MONITORING_STATUS.ACTIVE)
  assert.equal(result.effectiveLastActivityAt, '2026-12-03T00:00:00.000Z')
  assert.equal(result.inactivityDays, 2)
  assert.ok(result.githubInactivityDays > 180)
  assert.equal(result.heartbeatInactivityDays, 2)
})

test('monitoringService never interprets GitHub API/network errors as inactivity and logs timestamped history', async () => {
  let shouldFail = false

  const { monitoringService, store, cleanup } = await setupService({
    async fetchRepositoryActivity() {
      if (shouldFail) {
        throw new GitHubServiceError('Network timeout', { code: 'NETWORK_ERROR' })
      }
      return {
        owner: 'octocat',
        repo: 'Hello-World',
        canonicalUrl: 'https://github.com/octocat/Hello-World',
        repoInfo: { fullName: 'octocat/Hello-World', stars: 10 },
        latestCommit: { shortSha: 'abc1234', message: 'feat: init' },
        latestEvent: null,
        lastActivityAt: '2026-06-01T00:00:00.000Z',
        rateLimit: { remaining: 59 },
      }
    },
  })

  try {
    const registered = await monitoringService.registerProject({
      name: 'Legacy Repo',
      url: 'https://github.com/octocat/Hello-World',
      inactivityThresholdDays: 90,
    })
    assert.equal(registered.status, MONITORING_STATUS.INACTIVE)
    assert.equal(registered.maintainerHeartbeat.lastHeartbeatAt, null)

    // Manual heartbeat restores ACTIVE while leaving githubSignal.lastActivityAt intact
    const afterHeartbeat = await monitoringService.recordHeartbeat(registered.id, {
      note: 'Maintainer still active offline',
    })
    assert.equal(afterHeartbeat.status, MONITORING_STATUS.ACTIVE)
    assert.equal(afterHeartbeat.maintainerHeartbeat.lastHeartbeatAt, NOW.toISOString())
    assert.equal(afterHeartbeat.githubSignal.lastActivityAt, '2026-06-01T00:00:00.000Z')

    // Simulated network failure transitions to ERROR, preserving prior GitHub metadata
    shouldFail = true
    const checkResult = await monitoringService.checkProject(registered.id)
    assert.equal(checkResult.ok, false)
    assert.equal(checkResult.project.status, MONITORING_STATUS.ERROR)
    assert.equal(checkResult.project.githubSignal.error.code, 'NETWORK_ERROR')
    assert.equal(checkResult.project.githubSignal.lastActivityAt, '2026-06-01T00:00:00.000Z')

    const history = await store.getHistory({ projectId: registered.id, limit: 10 })
    assert.equal(history.length, 3)
    assert.equal(history[0].eventType, 'CHECK_ERROR')
    assert.equal(history[1].eventType, 'MANUAL_HEARTBEAT')
    assert.equal(history[2].eventType, 'PROJECT_REGISTERED')
    assert.ok(history.every((item) => typeof item.timestamp === 'string'))
  } finally {
    await cleanup()
  }
})
