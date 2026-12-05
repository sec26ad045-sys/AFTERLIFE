import dotenv from 'dotenv'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const backendRoot = path.resolve(__dirname, '..', '..')

dotenv.config({ path: path.join(backendRoot, '.env') })

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function parseRatio(value, fallback) {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) && parsed > 0 && parsed < 1 ? parsed : fallback
}

export const config = {
  backendRoot,
  port: parsePositiveInt(process.env.PORT, 5000),
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  githubToken: (process.env.GITHUB_TOKEN || '').trim(),
  githubApiBaseUrl: process.env.GITHUB_API_BASE_URL || 'https://api.github.com',
  githubRequestTimeoutMs: parsePositiveInt(process.env.GITHUB_REQUEST_TIMEOUT_MS, 10000),
  monitorCronSchedule: process.env.MONITOR_CRON_SCHEDULE || '*/15 * * * *',
  enableScheduler: process.env.ENABLE_SCHEDULER !== 'false',
  defaultInactivityDays: parsePositiveInt(process.env.DEFAULT_INACTIVITY_DAYS, 90),
  warningThresholdRatio: parseRatio(process.env.WARNING_THRESHOLD_RATIO, 0.75),
  dataFilePath: path.resolve(
    backendRoot,
    process.env.DATA_FILE_PATH || './data/monitoring-store.json',
  ),
  maxHistoryPerProject: parsePositiveInt(process.env.MAX_HISTORY_PER_PROJECT, 100),
}
