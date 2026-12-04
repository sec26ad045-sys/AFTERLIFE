const GITHUB_SEGMENT_PATTERN = /^[A-Za-z0-9_.-]+$/

export class GitHubServiceError extends Error {
  constructor(message, { code = 'API_ERROR', statusCode = null, rateLimit = null, cause = null } = {}) {
    super(message)
    this.name = 'GitHubServiceError'
    this.code = code
    this.statusCode = statusCode
    this.rateLimit = rateLimit
    if (cause) {
      this.cause = cause
    }
  }
}

/**
 * Parses and validates a GitHub repository URL (`https://github.com/owner/repo`).
 */
export function parseGitHubUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new GitHubServiceError('GitHub repository URL is required.', {
      code: 'INVALID_URL',
    })
  }

  let parsed
  try {
    parsed = new URL(rawUrl.trim())
  } catch (error) {
    throw new GitHubServiceError('Please provide a valid URL.', {
      code: 'INVALID_URL',
      cause: error,
    })
  }

  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') {
    throw new GitHubServiceError('URL must point to https://github.com/<owner>/<repo>.', {
      code: 'INVALID_URL',
    })
  }

  const segments = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
  if (segments.length !== 2) {
    throw new GitHubServiceError('URL must match https://github.com/<owner>/<repo>.', {
      code: 'INVALID_URL',
    })
  }

  const owner = segments[0]
  const repo = segments[1].replace(/\.git$/i, '')

  if (!GITHUB_SEGMENT_PATTERN.test(owner) || !repo || !GITHUB_SEGMENT_PATTERN.test(repo)) {
    throw new GitHubServiceError('Invalid GitHub owner or repository name.', {
      code: 'INVALID_URL',
    })
  }

  return {
    owner,
    repo,
    canonicalUrl: `https://github.com/${owner}/${repo}`,
  }
}

function extractRateLimit(headers) {
  if (!headers || typeof headers.get !== 'function') {
    return null
  }

  const limit = headers.get('x-ratelimit-limit')
  const remaining = headers.get('x-ratelimit-remaining')
  const reset = headers.get('x-ratelimit-reset')

  if (limit === null && remaining === null && reset === null) {
    return null
  }

  const resetEpoch = reset ? Number.parseInt(reset, 10) : null
  return {
    limit: limit !== null ? Number.parseInt(limit, 10) : null,
    remaining: remaining !== null ? Number.parseInt(remaining, 10) : null,
    resetAt: Number.isFinite(resetEpoch) ? new Date(resetEpoch * 1000).toISOString() : null,
  }
}

function classifyHttpError(statusCode, payloadMessage, rateLimit) {
  if (statusCode === 401) {
    return {
      code: 'UNAUTHORIZED',
      message: payloadMessage || 'GitHub API authentication failed.',
    }
  }

  if (statusCode === 429 || (statusCode === 403 && rateLimit?.remaining === 0)) {
    return {
      code: 'RATE_LIMITED',
      message: payloadMessage || 'GitHub API rate limit exceeded.',
    }
  }

  if (statusCode === 403) {
    return {
      code: 'FORBIDDEN',
      message: payloadMessage || 'Access to GitHub repository resource is forbidden.',
    }
  }

  if (statusCode === 404) {
    return {
      code: 'NOT_FOUND',
      message: payloadMessage || 'GitHub repository was not found or is private.',
    }
  }

  if (statusCode >= 500) {
    return {
      code: 'GITHUB_SERVER_ERROR',
      message: payloadMessage || `GitHub API returned server error (${statusCode}).`,
    }
  }

  return {
    code: 'API_ERROR',
    message: payloadMessage || `GitHub API request failed with status ${statusCode}.`,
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

/**
 * Creates a GitHub REST API client that fetches repository metadata and
 * latest activity without masking network or API errors as inactivity.
 */
export function createGitHubService({
  baseUrl = 'https://api.github.com',
  token = '',
  timeoutMs = 10000,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('A valid fetch implementation is required.')
  }

  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '')

  async function requestJson(endpoint, { allowStatuses = [] } = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)

    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'AFTERLIFE-Monitoring-Backend/0.1.0',
      'X-GitHub-Api-Version': '2022-11-28',
    }

    if (token) {
      headers.Authorization = `Bearer ${token}`
    }

    let response
    try {
      response = await fetchImpl(`${normalizedBaseUrl}${endpoint}`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      })
    } catch (error) {
      const isTimeout = error?.name === 'AbortError'
      throw new GitHubServiceError(
        isTimeout
          ? `GitHub API request timed out after ${timeoutMs}ms.`
          : `Network error while contacting GitHub API: ${error.message}`,
        {
          code: 'NETWORK_ERROR',
          cause: error,
        },
      )
    } finally {
      clearTimeout(timer)
    }

    const rateLimit = extractRateLimit(response.headers)

    let data = null
    try {
      const text = await response.text()
      data = text ? JSON.parse(text) : null
    } catch (error) {
      if (!response.ok) {
        const classified = classifyHttpError(response.status, null, rateLimit)
        throw new GitHubServiceError(classified.message, {
          code: classified.code,
          statusCode: response.status,
          rateLimit,
          cause: error,
        })
      }

      throw new GitHubServiceError('Received invalid JSON from GitHub API.', {
        code: 'API_ERROR',
        statusCode: response.status,
        rateLimit,
        cause: error,
      })
    }

    if (allowStatuses.includes(response.status)) {
      return { status: response.status, data, rateLimit, allowed: true }
    }

    if (!response.ok) {
      const classified = classifyHttpError(response.status, data?.message, rateLimit)
      throw new GitHubServiceError(classified.message, {
        code: classified.code,
        statusCode: response.status,
        rateLimit,
      })
    }

    return { status: response.status, data, rateLimit, allowed: false }
  }

  return {
    parseGitHubUrl,

    /**
     * Fetches repository metadata, latest commit, and recent public events.
     * Throws GitHubServiceError on any API or network failure so callers
     * can record ERROR status instead of falsely treating failures as inactivity.
     */
    async fetchRepositoryActivity(target) {
      const { owner, repo, canonicalUrl } =
        typeof target === 'string'
          ? parseGitHubUrl(target)
          : parseGitHubUrl(target?.url || `https://github.com/${target?.owner}/${target?.repo}`)

      const encodedOwner = encodeURIComponent(owner)
      const encodedRepo = encodeURIComponent(repo)

      const repoRes = await requestJson(`/repos/${encodedOwner}/${encodedRepo}`)
      const repoData = repoRes.data

      const [commitsRes, eventsRes] = await Promise.all([
        // GitHub returns 409 for an empty repository with no commits yet.
        requestJson(`/repos/${encodedOwner}/${encodedRepo}/commits?per_page=1`, {
          allowStatuses: [409],
        }),
        requestJson(`/repos/${encodedOwner}/${encodedRepo}/events/public?per_page=5`, {
          allowStatuses: [404],
        }),
      ])

      const latestCommitRaw =
        !commitsRes.allowed && Array.isArray(commitsRes.data) && commitsRes.data.length > 0
          ? commitsRes.data[0]
          : null

      const latestCommit = latestCommitRaw
        ? {
            sha: latestCommitRaw.sha,
            shortSha: latestCommitRaw.sha?.slice(0, 7) || null,
            message: latestCommitRaw.commit?.message?.split('\n')[0] || '',
            authorName:
              latestCommitRaw.commit?.author?.name ||
              latestCommitRaw.author?.login ||
              null,
            committedAt:
              latestCommitRaw.commit?.committer?.date ||
              latestCommitRaw.commit?.author?.date ||
              null,
            htmlUrl: latestCommitRaw.html_url || null,
          }
        : null

      const latestEventRaw =
        !eventsRes.allowed && Array.isArray(eventsRes.data) && eventsRes.data.length > 0
          ? eventsRes.data[0]
          : null

      const latestEvent = latestEventRaw
        ? {
            id: latestEventRaw.id || null,
            type: latestEventRaw.type || null,
            actor: latestEventRaw.actor?.login || null,
            createdAt: latestEventRaw.created_at || null,
          }
        : null

      const repoInfo = {
        id: repoData.id,
        name: repoData.name,
        fullName: repoData.full_name,
        description: repoData.description || null,
        htmlUrl: repoData.html_url || canonicalUrl,
        defaultBranch: repoData.default_branch || 'main',
        isPrivate: Boolean(repoData.private),
        isArchived: Boolean(repoData.archived),
        stars: repoData.stargazers_count ?? 0,
        forks: repoData.forks_count ?? 0,
        openIssues: repoData.open_issues_count ?? 0,
        pushedAt: repoData.pushed_at || null,
        updatedAt: repoData.updated_at || null,
        createdAt: repoData.created_at || null,
      }

      const lastActivityAt = pickLatestIsoTimestamp([
        repoInfo.pushedAt,
        latestCommit?.committedAt,
        latestEvent?.createdAt,
      ])

      return {
        owner: repoData.owner?.login || owner,
        repo: repoData.name || repo,
        canonicalUrl: repoInfo.htmlUrl,
        repoInfo,
        latestCommit,
        latestEvent,
        lastActivityAt,
        rateLimit: eventsRes.rateLimit || commitsRes.rateLimit || repoRes.rateLimit,
        checkedAt: new Date().toISOString(),
      }
    },
  }
}
