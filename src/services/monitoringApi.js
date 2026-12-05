const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000/api'

export class ApiClientError extends Error {
  constructor(message, { status = 0, code = 'API_ERROR' } = {}) {
    super(message)
    this.name = 'ApiClientError'
    this.status = status
    this.code = code
  }
}

async function request(path, options = {}) {
  const { body, headers = {}, ...rest } = options
  const hasBody = body !== undefined

  let response
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...rest,
      headers: {
        Accept: 'application/json',
        ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      ...(hasBody ? { body: JSON.stringify(body) } : {}),
    })
  } catch {
    throw new ApiClientError(
      `Unable to reach the monitoring backend at ${API_BASE_URL}. Make sure the backend server is running on port 5000.`,
      { status: 0, code: 'NETWORK_ERROR' },
    )
  }

  let data
  try {
    const text = await response.text()
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }

  if (!response.ok) {
    const message =
      data?.error?.message ||
      data?.message ||
      `Request failed with status ${response.status}.`
    const code = data?.error?.code || 'API_ERROR'
    throw new ApiClientError(message, { status: response.status, code })
  }

  return data
}

export function fetchHealth() {
  return request('/health')
}

export function fetchProjects() {
  return request('/projects')
}

export function registerProject({ name, url, inactivityThresholdDays }) {
  const payload = { name, url }
  if (inactivityThresholdDays !== '' && inactivityThresholdDays !== undefined && inactivityThresholdDays !== null) {
    payload.inactivityThresholdDays = Number(inactivityThresholdDays)
  }

  return request('/projects', {
    method: 'POST',
    body: payload,
  })
}

export function deleteProject(projectId) {
  return request(`/projects/${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
  })
}

export function recordProjectHeartbeat(projectId, note) {
  return request(`/projects/${encodeURIComponent(projectId)}/heartbeat`, {
    method: 'POST',
    body: note ? { note } : {},
  })
}

export function triggerMonitoringCheck(projectId = null) {
  return request('/monitoring/check', {
    method: 'POST',
    body: projectId ? { projectId } : {},
  })
}

export function fetchMonitoringSummary(limit = 20) {
  return request(`/monitoring/summary?limit=${encodeURIComponent(limit)}`)
}
