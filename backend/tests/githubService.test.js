import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createGitHubService,
  GitHubServiceError,
  parseGitHubUrl,
} from '../src/services/githubService.js'

function mockResponse(status, body, headers = {}) {
  const normalizedHeaders = new Map(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]),
  )

  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return normalizedHeaders.get(name.toLowerCase()) ?? null
      },
    },
    async text() {
      return body === null ? '' : JSON.stringify(body)
    },
  }
}

test('parseGitHubUrl accepts valid GitHub repository URLs and rejects invalid ones', () => {
  const parsed = parseGitHubUrl('https://github.com/octocat/Hello-World/')
  assert.deepEqual(parsed, {
    owner: 'octocat',
    repo: 'Hello-World',
    canonicalUrl: 'https://github.com/octocat/Hello-World',
  })

  const parsedWithGit = parseGitHubUrl('https://github.com/octocat/Hello-World.git')
  assert.equal(parsedWithGit.repo, 'Hello-World')

  assert.throws(
    () => parseGitHubUrl('http://github.com/octocat/Hello-World'),
    (err) => err instanceof GitHubServiceError && err.code === 'INVALID_URL',
  )
  assert.throws(
    () => parseGitHubUrl('https://gitlab.com/octocat/Hello-World'),
    (err) => err instanceof GitHubServiceError && err.code === 'INVALID_URL',
  )
  assert.throws(
    () => parseGitHubUrl('https://github.com/octocat'),
    (err) => err instanceof GitHubServiceError && err.code === 'INVALID_URL',
  )
})

test('fetchRepositoryActivity fetches repo metadata, latest commit, and latest event', async () => {
  const calls = []
  const fakeFetch = async (url, init) => {
    calls.push({ url, headers: init.headers })
    if (url.endsWith('/repos/octocat/Hello-World')) {
      return mockResponse(
        200,
        {
          id: 1296269,
          name: 'Hello-World',
          full_name: 'octocat/Hello-World',
          description: 'My first repository on GitHub!',
          html_url: 'https://github.com/octocat/Hello-World',
          default_branch: 'master',
          private: false,
          archived: false,
          stargazers_count: 100,
          forks_count: 50,
          open_issues_count: 3,
          pushed_at: '2026-11-20T10:00:00Z',
          updated_at: '2026-11-21T10:00:00Z',
          created_at: '2020-01-01T00:00:00Z',
          owner: { login: 'octocat' },
        },
        { 'x-ratelimit-remaining': '4999', 'x-ratelimit-limit': '5000' },
      )
    }

    if (url.includes('/commits?per_page=1')) {
      return mockResponse(200, [
        {
          sha: '7fd1a60b01f91b314f59955a4e4d4e80d8edf11d',
          html_url: 'https://github.com/octocat/Hello-World/commit/7fd1a60',
          commit: {
            message: 'Initial commit\n\nDetails',
            author: { name: 'The Octocat', date: '2026-11-22T12:00:00Z' },
            committer: { date: '2026-11-22T12:00:00Z' },
          },
        },
      ])
    }

    if (url.includes('/events/public?per_page=5')) {
      return mockResponse(200, [
        {
          id: '12345',
          type: 'PushEvent',
          actor: { login: 'octocat' },
          created_at: '2026-11-23T08:30:00Z',
        },
      ])
    }

    throw new Error(`Unexpected URL: ${url}`)
  }

  const github = createGitHubService({ token: 'test-token', fetchImpl: fakeFetch })
  const activity = await github.fetchRepositoryActivity('https://github.com/octocat/Hello-World')

  assert.equal(calls[0].headers.Authorization, 'Bearer test-token')
  assert.equal(activity.repoInfo.fullName, 'octocat/Hello-World')
  assert.equal(activity.latestCommit.shortSha, '7fd1a60')
  assert.equal(activity.latestCommit.message, 'Initial commit')
  assert.equal(activity.latestEvent.type, 'PushEvent')
  assert.equal(activity.lastActivityAt, '2026-11-23T08:30:00.000Z')
  assert.equal(activity.rateLimit.remaining, 4999)
})

test('fetchRepositoryActivity surfaces rate-limit and network errors instead of reporting inactivity', async () => {
  const rateLimitedGithub = createGitHubService({
    fetchImpl: async () =>
      mockResponse(
        403,
        { message: 'API rate limit exceeded' },
        { 'x-ratelimit-remaining': '0', 'x-ratelimit-limit': '60' },
      ),
  })

  await assert.rejects(
    () => rateLimitedGithub.fetchRepositoryActivity('https://github.com/octocat/Hello-World'),
    (err) => err instanceof GitHubServiceError && err.code === 'RATE_LIMITED' && err.statusCode === 403,
  )

  const networkErrorGithub = createGitHubService({
    fetchImpl: async () => {
      throw new TypeError('fetch failed')
    },
  })

  await assert.rejects(
    () => networkErrorGithub.fetchRepositoryActivity('https://github.com/octocat/Hello-World'),
    (err) => err instanceof GitHubServiceError && err.code === 'NETWORK_ERROR',
  )
})
