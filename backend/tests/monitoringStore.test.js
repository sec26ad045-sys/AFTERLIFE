import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createMonitoringStore } from '../src/store/monitoringStore.js'

async function createTempStore(options = {}) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'afterlife-store-'))
  const filePath = path.join(tempDir, 'monitoring-store.json')
  const store = createMonitoringStore({ filePath, ...options })
  return { tempDir, filePath, store }
}

test('monitoringStore initializes, persists, and reloads projects across instances', async () => {
  const { tempDir, filePath, store } = await createTempStore()

  try {
    const initial = await store.init()
    assert.deepEqual(initial.projects, [])
    assert.deepEqual(initial.history, [])
    assert.equal(initial.scheduler.lastSweepStatus, 'IDLE')

    const created = await store.createProject({
      name: 'Afterlife Core',
      url: 'https://github.com/octocat/Hello-World',
      owner: 'octocat',
      repo: 'Hello-World',
      inactivityThresholdDays: 90,
      status: 'ACTIVE',
    })

    assert.ok(created.id)
    assert.equal(created.name, 'Afterlife Core')
    assert.equal(created.maintainerHeartbeat.lastHeartbeatAt, null)
    assert.equal(created.maintainerHeartbeat.totalHeartbeats, 0)

    const reloadedStore = createMonitoringStore({ filePath })
    const projects = await reloadedStore.listProjects()
    assert.equal(projects.length, 1)
    assert.equal(projects[0].id, created.id)
    assert.equal(projects[0].repo, 'Hello-World')
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('monitoringStore keeps manual maintainer heartbeat separate and trims history per project', async () => {
  const { tempDir, store } = await createTempStore({ maxHistoryPerProject: 2 })

  try {
    const project = await store.createProject({
      name: 'Signal Test',
      url: 'https://github.com/octocat/Spoon-Knife',
      owner: 'octocat',
      repo: 'Spoon-Knife',
      inactivityThresholdDays: 60,
    })

    const hbTimestamp = '2026-12-05T00:00:00.000Z'
    const updated = await store.recordMaintainerHeartbeat(project.id, {
      timestamp: hbTimestamp,
      note: 'Maintainer checked in manually',
    })

    assert.equal(updated.maintainerHeartbeat.lastHeartbeatAt, hbTimestamp)
    assert.equal(updated.maintainerHeartbeat.note, 'Maintainer checked in manually')
    assert.equal(updated.maintainerHeartbeat.totalHeartbeats, 1)
    assert.equal(updated.githubSignal.lastActivityAt, null)

    await store.appendHistory({
      projectId: project.id,
      projectName: project.name,
      eventType: 'PROJECT_REGISTERED',
      status: 'ACTIVE',
      message: 'First entry',
      timestamp: '2026-12-01T00:00:00.000Z',
    })
    await store.appendHistory({
      projectId: project.id,
      projectName: project.name,
      eventType: 'GITHUB_CHECK',
      status: 'ACTIVE',
      message: 'Second entry',
      timestamp: '2026-12-02T00:00:00.000Z',
    })
    await store.appendHistory({
      projectId: project.id,
      projectName: project.name,
      eventType: 'MANUAL_HEARTBEAT',
      status: 'ACTIVE',
      message: 'Third entry',
      timestamp: '2026-12-03T00:00:00.000Z',
    })

    const history = await store.getHistory({ projectId: project.id, limit: 10 })
    assert.equal(history.length, 2)
    assert.equal(history[0].message, 'Third entry')
    assert.equal(history[1].message, 'Second entry')

    const deleted = await store.deleteProject(project.id)
    assert.equal(deleted, true)
    assert.equal((await store.listProjects()).length, 0)
    assert.equal((await store.getHistory({ projectId: project.id })).length, 0)
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})
