import { useCallback, useEffect, useState } from 'react'
import './App.css'
import {
  deleteProject,
  fetchHealth,
  fetchMonitoringSummary,
  fetchProjects,
  recordProjectHeartbeat,
  registerProject,
  triggerMonitoringCheck,
} from './services/monitoringApi.js'

const NAVIGATION = [
  { name: 'Overview', icon: '◫' },
  { name: 'Projects', icon: '⌘' },
  { name: 'Digital Will', icon: '◇' },
  { name: 'Guardians', icon: '♧' },
  { name: 'Succession', icon: '↗' },
]

const GITHUB_URL_PATTERN = /^https:\/\/github\.com\/[^/]+\/[^/]+(\.git)?\/?$/

function formatDateTime(isoString) {
  if (!isoString) {
    return 'Never'
  }
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) {
    return 'Unknown'
  }
  return date.toLocaleString()
}

function formatInactivity(days) {
  if (days === null || days === undefined) {
    return 'No activity recorded'
  }
  if (days < 1) {
    return '< 1 day ago'
  }
  const rounded = Math.round(days * 10) / 10
  return `${rounded} ${rounded === 1 ? 'day' : 'days'} ago`
}

function getStatusClass(status) {
  switch (status) {
    case 'ACTIVE':
      return 'status-active'
    case 'WARNING':
      return 'status-warning'
    case 'INACTIVE':
      return 'status-inactive'
    case 'ERROR':
      return 'status-error'
    default:
      return ''
  }
}

function getTimelineTitle(eventType) {
  switch (eventType) {
    case 'PROJECT_REGISTERED':
      return 'Project registered'
    case 'GITHUB_CHECK':
      return 'GitHub activity checked'
    case 'MANUAL_HEARTBEAT':
      return 'Maintainer heartbeat recorded'
    case 'CHECK_ERROR':
      return 'Monitoring check error'
    default:
      return 'Monitoring event'
  }
}

function App() {
  const [activeTab, setActiveTab] = useState('Overview')
  const [projects, setProjects] = useState([])
  const [summary, setSummary] = useState(null)
  const [health, setHealth] = useState(null)

  const [isLoading, setIsLoading] = useState(true)
  const [isCheckingAll, setIsCheckingAll] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [busyProjects, setBusyProjects] = useState({})
  const [errorMessage, setErrorMessage] = useState('')
  const [formError, setFormError] = useState('')

  const [projectName, setProjectName] = useState('')
  const [githubUrl, setGithubUrl] = useState('')
  const [inactivityThresholdDays, setInactivityThresholdDays] = useState('90')
  const [showForm, setShowForm] = useState(false)
  const [heartbeatNotes, setHeartbeatNotes] = useState({})

  const refreshDashboard = useCallback(async () => {
    const [projectsData, summaryData, healthData] = await Promise.all([
      fetchProjects(),
      fetchMonitoringSummary(15),
      fetchHealth(),
    ])

    setProjects(Array.isArray(projectsData?.projects) ? projectsData.projects : [])
    setSummary(summaryData || null)
    setHealth(healthData || null)
    setErrorMessage('')
  }, [])

  useEffect(() => {
    let cancelled = false

    async function loadInitial() {
      try {
        const [projectsData, summaryData, healthData] = await Promise.all([
          fetchProjects(),
          fetchMonitoringSummary(15),
          fetchHealth(),
        ])

        if (cancelled) return
        setProjects(Array.isArray(projectsData?.projects) ? projectsData.projects : [])
        setSummary(summaryData || null)
        setHealth(healthData || null)
        setErrorMessage('')
      } catch (error) {
        if (cancelled) return
        setHealth(null)
        setErrorMessage(error.message || 'Failed to load monitoring data.')
      } finally {
        if (!cancelled) {
          setIsLoading(false)
        }
      }
    }

    loadInitial()
    return () => {
      cancelled = true
    }
  }, [])

  const handleRetryLoad = async () => {
    setIsLoading(true)
    try {
      await refreshDashboard()
    } catch (error) {
      setHealth(null)
      setErrorMessage(error.message || 'Failed to load monitoring data.')
    } finally {
      setIsLoading(false)
    }
  }

  const setProjectBusy = (projectId, action) => {
    setBusyProjects((prev) => {
      if (!action) {
        const next = { ...prev }
        delete next[projectId]
        return next
      }
      return { ...prev, [projectId]: action }
    })
  }

  const addProject = async (e) => {
    e.preventDefault()
    setFormError('')
    setErrorMessage('')

    const name = projectName.trim()
    const url = githubUrl.trim()
    const threshold = inactivityThresholdDays.trim()

    if (!name || !url) {
      setFormError('Please fill in project name and GitHub repository URL.')
      return
    }

    if (!GITHUB_URL_PATTERN.test(url)) {
      setFormError('Please enter a valid GitHub repository URL (https://github.com/owner/repo).')
      return
    }

    if (threshold !== '') {
      const parsed = Number(threshold)
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 3650) {
        setFormError('Inactivity threshold must be a whole number between 1 and 3650 days.')
        return
      }
    }

    setIsSubmitting(true)
    try {
      await registerProject({
        name,
        url,
        inactivityThresholdDays: threshold === '' ? undefined : Number(threshold),
      })
      setProjectName('')
      setGithubUrl('')
      setInactivityThresholdDays('90')
      setShowForm(false)
      await refreshDashboard()
    } catch (error) {
      setFormError(error.message || 'Failed to register project.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleDeleteProject = async (project) => {
    setErrorMessage('')
    setProjectBusy(project.id, 'delete')
    try {
      await deleteProject(project.id)
      await refreshDashboard()
    } catch (error) {
      setErrorMessage(error.message || `Failed to delete ${project.name}.`)
    } finally {
      setProjectBusy(project.id, null)
    }
  }

  const handleRecordHeartbeat = async (project) => {
    setErrorMessage('')
    setProjectBusy(project.id, 'heartbeat')
    try {
      const note = (heartbeatNotes[project.id] || '').trim()
      await recordProjectHeartbeat(project.id, note)
      setHeartbeatNotes((prev) => {
        const next = { ...prev }
        delete next[project.id]
        return next
      })
      await refreshDashboard()
    } catch (error) {
      setErrorMessage(error.message || `Failed to record heartbeat for ${project.name}.`)
    } finally {
      setProjectBusy(project.id, null)
    }
  }

  const handleCheckNow = async (projectId = null) => {
    setErrorMessage('')
    if (projectId) {
      setProjectBusy(projectId, 'check')
    } else {
      setIsCheckingAll(true)
    }

    try {
      await triggerMonitoringCheck(projectId)
      await refreshDashboard()
    } catch (error) {
      setErrorMessage(error.message || 'Monitoring check failed.')
    } finally {
      if (projectId) {
        setProjectBusy(projectId, null)
      } else {
        setIsCheckingAll(false)
      }
    }
  }

  const counts = summary?.counts || {
    total: projects.length,
    active: projects.filter((p) => p.status === 'ACTIVE').length,
    warning: projects.filter((p) => p.status === 'WARNING').length,
    inactive: projects.filter((p) => p.status === 'INACTIVE').length,
    error: projects.filter((p) => p.status === 'ERROR').length,
  }

  const recentHistory = summary?.recentHistory || []

  const renderProjects = () => (
    <div className="project-content">
      <div className="project-toolbar">
        <div>
          <h3>Registered Projects</h3>
          <p>Manage your protected open-source projects and monitoring signals.</p>
        </div>

        <div className="toolbar-actions">
          <button
            type="button"
            className="secondary-btn"
            onClick={() => handleCheckNow(null)}
            disabled={isCheckingAll || projects.length === 0 || isLoading}
          >
            {isCheckingAll ? 'Checking...' : 'Check Now'}
          </button>

          <button
            type="button"
            className="primary-btn"
            onClick={() => {
              setShowForm(!showForm)
              setFormError('')
            }}
          >
            {showForm ? 'Cancel' : '+ Add Project'}
          </button>
        </div>
      </div>

      {showForm && (
        <form className="project-form" onSubmit={addProject} noValidate>
          <h3>Register a new project</h3>

          {formError && (
            <div className="inline-error" role="alert">
              {formError}
            </div>
          )}

          <label htmlFor="project-name">Project Name</label>
          <input
            id="project-name"
            type="text"
            placeholder="Enter project name"
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            disabled={isSubmitting}
            required
          />

          <label htmlFor="github-url">GitHub Repository URL</label>
          <input
            id="github-url"
            type="url"
            placeholder="https://github.com/username/repository"
            value={githubUrl}
            onChange={(e) => setGithubUrl(e.target.value)}
            disabled={isSubmitting}
            required
          />

          <label htmlFor="inactivity-days">Inactivity Threshold (Days)</label>
          <input
            id="inactivity-days"
            type="number"
            min="1"
            max="3650"
            placeholder="90"
            value={inactivityThresholdDays}
            onChange={(e) => setInactivityThresholdDays(e.target.value)}
            disabled={isSubmitting}
          />

          <button type="submit" className="primary-btn" disabled={isSubmitting}>
            {isSubmitting ? 'Registering...' : 'Register Project →'}
          </button>
        </form>
      )}

      {isLoading && projects.length === 0 ? (
        <div className="empty-state loading-state">
          <div className="empty-icon">⌘</div>
          <h3>Loading monitored projects...</h3>
          <p>Fetching repository activity and heartbeat records from the backend.</p>
        </div>
      ) : projects.length === 0 ? (
        <div className="empty-state">
          <div className="empty-icon">⌘</div>
          <h3>No projects registered yet</h3>
          <p>
            Register your first GitHub project to begin its
            digital continuity journey.
          </p>
          {!showForm && (
            <button
              type="button"
              className="primary-btn"
              onClick={() => setShowForm(true)}
            >
              + Register First Project
            </button>
          )}
        </div>
      ) : (
        <div className="registered-projects">
          {projects.map((project) => {
            const busyAction = busyProjects[project.id]
            const isBusy = Boolean(busyAction) || isCheckingAll
            const githubError = project.githubSignal?.error
            const latestCommit = project.githubSignal?.latestCommit

            return (
              <div className="registered-card" key={project.id}>
                <div className="card-header">
                  <div>
                    <h3>{project.name}</h3>
                    <a href={project.url} target="_blank" rel="noreferrer">
                      {project.owner}/{project.repo}
                    </a>
                  </div>
                  <span className={`tag status-badge ${getStatusClass(project.status)}`}>
                    {project.status || 'UNKNOWN'}
                  </span>
                </div>

                {githubError && (
                  <div className="signal-error" role="alert">
                    <strong>GitHub check error ({githubError.code}):</strong>{' '}
                    {githubError.message} — API errors are never treated as inactivity.
                  </div>
                )}

                <div className="signal-grid">
                  <div className="signal-box">
                    <span className="signal-label">GITHUB REPOSITORY ACTIVITY</span>
                    <strong>{formatDateTime(project.githubSignal?.lastActivityAt)}</strong>
                    <small>
                      {latestCommit
                        ? `Commit ${latestCommit.shortSha}: ${latestCommit.message}`
                        : `Last checked: ${formatDateTime(project.githubSignal?.lastCheckedAt)}`}
                    </small>
                  </div>

                  <div className="signal-box">
                    <span className="signal-label">MANUAL MAINTAINER HEARTBEAT</span>
                    <strong>{formatDateTime(project.maintainerHeartbeat?.lastHeartbeatAt)}</strong>
                    <small>
                      Check-ins: {project.maintainerHeartbeat?.totalHeartbeats ?? 0}
                      {project.maintainerHeartbeat?.note
                        ? ` · "${project.maintainerHeartbeat.note}"`
                        : ''}
                    </small>
                  </div>

                  <div className="signal-box">
                    <span className="signal-label">EFFECTIVE INACTIVITY</span>
                    <strong>{formatInactivity(project.inactivityDays)}</strong>
                    <small>Threshold: {project.inactivityThresholdDays} days</small>
                  </div>
                </div>

                <div className="card-actions">
                  <input
                    type="text"
                    className="heartbeat-input"
                    placeholder="Optional heartbeat note..."
                    maxLength={500}
                    value={heartbeatNotes[project.id] || ''}
                    onChange={(e) =>
                      setHeartbeatNotes((prev) => ({
                        ...prev,
                        [project.id]: e.target.value,
                      }))
                    }
                    disabled={isBusy}
                    aria-label={`Heartbeat note for ${project.name}`}
                  />

                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => handleRecordHeartbeat(project)}
                    disabled={isBusy}
                  >
                    {busyAction === 'heartbeat' ? 'Recording...' : 'Record Heartbeat'}
                  </button>

                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => handleCheckNow(project.id)}
                    disabled={isBusy}
                  >
                    {busyAction === 'check' ? 'Checking...' : 'Check Now'}
                  </button>

                  <button
                    type="button"
                    className="danger-btn"
                    onClick={() => handleDeleteProject(project)}
                    disabled={isBusy}
                  >
                    {busyAction === 'delete' ? 'Deleting...' : 'Delete'}
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">A</div>
          <div>
            <h2>AFTERLIFE</h2>
            <span>SUCCESSION PROTOCOL</span>
          </div>
        </div>

        <p className="menu-label">WORKSPACE</p>

        <nav>
          {NAVIGATION.map((item) => (
            <button
              key={item.name}
              type="button"
              className={
                activeTab === item.name
                  ? 'nav-item active'
                  : 'nav-item'
              }
              onClick={() => {
                setActiveTab(item.name)
                setShowForm(false)
                setFormError('')
              }}
            >
              <span>{item.icon}</span>
              {item.name}
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className={`status-dot ${health ? 'online' : 'offline'}`}></div>
          <span>Protocol Status</span>
          <strong>
            {isLoading
              ? 'Connecting'
              : health
                ? health.scheduler?.active
                  ? 'Monitoring'
                  : 'Connected'
                : 'Offline'}
          </strong>
          <p>
            {health
              ? `Port ${health.port} · ${health.scheduler?.schedule || 'Manual'}`
              : 'Version 0.2.0 · Offline'}
          </p>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <span className="breadcrumb">WORKSPACE /</span>
            <span className="breadcrumb-current">
              {activeTab.toUpperCase()}
            </span>
          </div>
          <div className="top-status">
            <span className={`live-dot ${health ? 'online' : 'offline'}`}></span>
            {isLoading
              ? 'CONNECTING TO BACKEND...'
              : health
                ? 'MONITORING INITIALIZED'
                : 'BACKEND OFFLINE'}
          </div>
        </header>

        <section className="welcome">
          <div>
            <p className="eyebrow">
              DIGITAL CONTINUITY INFRASTRUCTURE
            </p>
            <h1>
              Nothing should <span>die with its creator.</span>
            </h1>
            <p className="subtitle">
              A succession protocol designed to keep open-source
              projects alive beyond their original maintainers.
            </p>
          </div>
          <div className="hero-symbol">A<span>.</span></div>
        </section>

        <section className="stats">
          <div className="stat-card">
            <span>MONITORED PROJECTS</span>
            <h2>{counts.total.toString().padStart(2, '0')}</h2>
            <p>
              {counts.total === 0
                ? 'Registered projects'
                : `${counts.active} active · ${counts.warning} warning · ${counts.inactive} inactive · ${counts.error} error`}
            </p>
          </div>

          <div className="stat-card">
            <span>ACTIVE GUARDIANS</span>
            <h2>00</h2>
            <p>Trusted successors</p>
          </div>

          <div className="stat-card">
            <span>DIGITAL WILLS</span>
            <h2>00</h2>
            <p>Continuity plans created</p>
          </div>

          <div className="stat-card">
            <span>SUCCESSIONS</span>
            <h2>00</h2>
            <p>Successful transfers</p>
          </div>
        </section>

        {errorMessage && (
          <div className="error-banner" role="alert">
            <span>{errorMessage}</span>
            <div className="banner-actions">
              <button type="button" className="secondary-btn" onClick={handleRetryLoad}>
                Retry
              </button>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => setErrorMessage('')}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        <section className="content-grid">
          <div className="panel project-panel">
            {activeTab === 'Overview' ? (
              <>
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">YOUR WORKSPACE</p>
                    <h2>Overview</h2>
                  </div>
                  <span className={`tag ${health ? 'status-active' : 'status-error'}`}>
                    {isLoading ? 'CONNECTING' : health ? 'ONLINE' : 'OFFLINE'}
                  </span>
                </div>

                <div className="empty-state">
                  <div className="empty-icon">⌘</div>
                  <h3>
                    {counts.total === 0
                      ? 'Your continuity journey starts here.'
                      : `${counts.total} monitored ${counts.total === 1 ? 'project' : 'projects'} tracked`}
                  </h3>
                  <p>
                    {counts.total === 0
                      ? 'Register an open-source project to begin building its succession plan.'
                      : `Active: ${counts.active} · Warning: ${counts.warning} · Inactive: ${counts.inactive} · Error: ${counts.error}. Last sweep: ${formatDateTime(summary?.scheduler?.lastSweepAt)}.`}
                  </p>
                  <div className="overview-actions">
                    <button
                      type="button"
                      className="primary-btn"
                      onClick={() => setActiveTab('Projects')}
                    >
                      Explore Projects →
                    </button>
                    {counts.total > 0 && (
                      <button
                        type="button"
                        className="secondary-btn"
                        onClick={() => handleCheckNow(null)}
                        disabled={isCheckingAll}
                      >
                        {isCheckingAll ? 'Checking...' : 'Check Now'}
                      </button>
                    )}
                  </div>
                </div>
              </>
            ) : activeTab === 'Projects' ? (
              renderProjects()
            ) : (
              <>
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">YOUR WORKSPACE</p>
                    <h2>{activeTab}</h2>
                  </div>
                  <span className="tag">IN DEVELOPMENT</span>
                </div>

                <div className="empty-state">
                  <div className="empty-icon">◇</div>
                  <h3>{activeTab} workspace</h3>
                  <p>
                    This module is being prepared for the
                    AFTERLIFE succession protocol.
                  </p>
                </div>
              </>
            )}
          </div>

          <div className="panel activity-panel">
            <p className="eyebrow">PROTOCOL ACTIVITY</p>
            <h2>System timeline</h2>

            <div className="timeline">
              <div className="timeline-item">
                <span className="timeline-dot purple"></span>
                <div>
                  <h4>Workspace initialized</h4>
                  <p>AFTERLIFE environment created</p>
                  <small>INITIALIZED</small>
                </div>
              </div>

              <div className="timeline-item">
                <span className={`timeline-dot ${health ? 'purple' : ''}`}></span>
                <div>
                  <h4>Heartbeat monitoring</h4>
                  <p>
                    {health
                      ? `Backend connected (${health.scheduler?.schedule || 'manual'}) · Last sweep: ${formatDateTime(summary?.scheduler?.lastSweepAt)}`
                      : 'Backend unreachable at http://localhost:5000/api'}
                  </p>
                  <small>{health ? 'ONLINE' : 'OFFLINE'}</small>
                </div>
              </div>

              {recentHistory.map((entry) => (
                <div className="timeline-item" key={entry.id}>
                  <span
                    className={`timeline-dot ${
                      entry.status === 'ERROR'
                        ? 'red'
                        : entry.status === 'WARNING' || entry.status === 'INACTIVE'
                          ? 'amber'
                          : 'purple'
                    }`}
                  ></span>
                  <div>
                    <h4>{getTimelineTitle(entry.eventType)}</h4>
                    <p>
                      {entry.projectName ? `${entry.projectName} — ` : ''}
                      {entry.message}
                    </p>
                    <small>
                      {entry.status} · {formatDateTime(entry.timestamp)}
                    </small>
                  </div>
                </div>
              ))}

              <div className="timeline-item">
                <span className="timeline-dot"></span>
                <div>
                  <h4>Succession protocol</h4>
                  <p>Awaiting digital will configuration</p>
                  <small>PENDING</small>
                </div>
              </div>
            </div>
          </div>
        </section>

        <footer>
          <span>AFTERLIFE © 2026</span>
          <span>BUILT FOR DIGITAL CONTINUITY.</span>
        </footer>
      </main>
    </div>
  )
}

export default App
