import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createApp } from '../src/app.js'
import { createMonitorScheduler } from '../src/jobs/monitorScheduler.js'
import { GitHubServiceError } from '../src/services/githubService.js'
import { createMonitoringService } from '../src/services/monitoringService.js'
import { createMonitoringStore } from '../src/store/monitoringStore.js'

async function startTestServer() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'afterlife-api-'))
  const store = createMonitoringStore({
    filePath: path.join(tempDir, 'monitoring-store.json'),
  })
  await store.init()

  let mode = 'active'

  const githubService = {
    parseGitHubUrl(url) {
      const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/?$/.exec((url || '').trim())
      if (!match) {
        throw new GitHubServiceError('URL must match https://github.com/<owner>/<repo>.', {
          code: 'INVALID_URL',
        })
      }
      return {
        owner: match[1],
        repo: match[2],
        canonicalUrl: `https://github.com/${match[1]}/${match[2]}`,
      }
    },
    async fetchRepositoryActivity(target) {
      const parsed =
        typeof target === 'string'
          ? githubService.parseGitHubUrl(target)
          : { owner: target.owner, repo: target.repo }
      const { owner, repo } = parsed

      if (mode === 'error') {
        throw new GitHubServiceError('GitHub API rate limit exceeded', {
          code: 'RATE_LIMITED',
          statusCode: 403,
        })
      }

      const lastActivityAt =
        mode === 'warning'
          ? new Date(Date.now() - 75 * 24 * 60 * 60 * 1000).toISOString()
          : new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()

      return {
        owner,
        repo,
        canonicalUrl: `https://github.com/${owner}/${repo}`,
        repoInfo: { fullName: `${owner}/${repo}`, stars: 42, defaultBranch: 'main' },
        latestCommit: { shortSha: '1234abc', message: 'chore: update', committedAt: lastActivityAt },
        latestEvent: null,
        lastActivityAt,
        rateLimit: { limit: 60, remaining: 58 },
      }
    },
  }

  const monitoringService = createMonitoringService({
    store,
    githubService,
    defaultInactivityDays: 90,
    warningThresholdRatio: 0.75,
  })

  const scheduler = createMonitorScheduler({
    monitoringService,
    schedule: '*/15 * * * *',
    enabled: false,
  })

  const app = createApp({
    store,
    monitoringService,
    scheduler,
    port: 5000,
    githubTokenConfigured: false,
  })

  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}`

  return {
    baseUrl,
    setMode(nextMode) {
      mode = nextMode
    },
    async close() {
      scheduler.stop()
      await new Promise((resolve) => server.close(resolve))
      await fs.rm(tempDir, { recursive: true, force: true })
    },
  }
}

test('API endpoints support full monitoring lifecycle and enforce validation/safety rules', async () => {
  const ctx = await startTestServer()

  try {
    // 1. Health endpoint
    const healthRes = await fetch(`${ctx.baseUrl}/api/health`)
    assert.equal(healthRes.status, 200)
    const health = await healthRes.json()
    assert.equal(health.status, 'ok')
    assert.equal(health.port, 5000)
    assert.equal(health.githubTokenConfigured, false)
    assert.equal(health.projectCount, 0)

    // 2. Validation errors on POST /api/projects
    const badUrlRes = await fetch(`${ctx.baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Bad', url: 'https://example.com/nope' }),
    })
    assert.equal(badUrlRes.status, 400)

    const badThresholdRes = await fetch(`${ctx.baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bad Threshold',
        url: 'https://github.com/octocat/Hello-World',
        inactivityThresholdDays: -5,
      }),
    })
    assert.equal(badThresholdRes.status, 400)

    // 3. Register valid project
    const createRes = await fetch(`${ctx.baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Afterlife Demo',
        url: 'https://github.com/octocat/Hello-World',
      }),
    })
    assert.equal(createRes.status, 201)
    const { project } = await createRes.json()
    assert.equal(project.status, 'ACTIVE')
    assert.equal(project.owner, 'octocat')

    // Duplicate registration -> 409 Conflict
    const dupRes = await fetch(`${ctx.baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Afterlife Demo Duplicate',
        url: 'https://github.com/octocat/Hello-World',
      }),
    })
    assert.equal(dupRes.status, 409)

    // 4. List projects
    const listRes = await fetch(`${ctx.baseUrl}/api/projects`)
    assert.equal(listRes.status, 200)
    const listData = await listRes.json()
    assert.equal(listData.count, 1)

    // 5. Check Now -> WARNING when GitHub activity ages
    ctx.setMode('warning')
    const checkWarnRes = await fetch(`${ctx.baseUrl}/api/monitoring/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert.equal(checkWarnRes.status, 200)
    const checkWarn = await checkWarnRes.json()
    assert.equal(checkWarn.mode, 'all')
    assert.equal(checkWarn.counts.warning, 1)
    assert.equal(checkWarn.projects[0].status, 'WARNING')

    // 6. Manual maintainer heartbeat restores ACTIVE while GitHub activity remains stale
    const hbRes = await fetch(`${ctx.baseUrl}/api/projects/${project.id}/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: 'Weekly maintainer check-in' }),
    })
    assert.equal(hbRes.status, 200)
    const hbData = await hbRes.json()
    assert.equal(hbData.project.status, 'ACTIVE')
    assert.equal(hbData.project.maintainerHeartbeat.totalHeartbeats, 1)
    assert.equal(hbData.project.maintainerHeartbeat.note, 'Weekly maintainer check-in')

    // 7. Check Now during GitHub API failure -> ERROR (never INACTIVE)
    ctx.setMode('error')
    const checkErrRes = await fetch(`${ctx.baseUrl}/api/monitoring/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: project.id }),
    })
    assert.equal(checkErrRes.status, 200)
    const checkErr = await checkErrRes.json()
    assert.equal(checkErr.mode, 'single')
    assert.equal(checkErr.ok, false)
    assert.equal(checkErr.project.status, 'ERROR')
    assert.equal(checkErr.project.githubSignal.error.code, 'RATE_LIMITED')

    // 8. Summary endpoint
    const summaryRes = await fetch(`${ctx.baseUrl}/api/monitoring/summary`)
    assert.equal(summaryRes.status, 200)
    const summary = await summaryRes.json()
    assert.equal(summary.counts.total, 1)
    assert.equal(summary.counts.error, 1)
    assert.equal(summary.signals.projectsWithManualHeartbeat, 1)
    assert.ok(summary.recentHistory.length >= 4)

    // 9. Delete project
    const delRes = await fetch(`${ctx.baseUrl}/api/projects/${project.id}`, {
      method: 'DELETE',
    })
    assert.equal(delRes.status, 200)
    const missingRes = await fetch(`${ctx.baseUrl}/api/projects/${project.id}`)
    assert.equal(missingRes.status, 404)

    // 10. Malformed JSON & unknown route handling
    const badJsonRes = await fetch(`${ctx.baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad json',
    })
    assert.equal(badJsonRes.status, 400)

    const notFoundRoute = await fetch(`${ctx.baseUrl}/api/does-not-exist`)
    assert.equal(notFoundRoute.status, 404)
  } finally {
    await ctx.close()
  }
})
