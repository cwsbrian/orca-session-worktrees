import { callLocalRuntime, chatPaneKey, verifiedRuntimeId } from './local.mjs'

const requestTimeout = 600
const refreshInterval = 5000
const maxConcurrentReads = 8

function optionLabel(value) {
  if (typeof value !== 'string') return null
  const label = value.replace(/\s+/g, ' ').trim().slice(0, 100)
  return label && label !== 'unknown' ? label : null
}

const isStringList = value => Array.isArray(value) && value.every(item => typeof item === 'string')

export function sessionDetails(options) {
  if (options?.sessionNeverStarted !== false) return null
  const current = options.current
  const defaulted = current?.defaulted
  const confirmed = current?.confirmed
  const canShowModel = defaulted == null || (isStringList(defaulted) && !defaulted.includes('model'))
  const model = canShowModel ? optionLabel(current?.model) : null
  const effort = model && (
    optionLabel(current?.reportedEffort) ||
    (current?.acceptedInputSources?.effort === 'saved' || (isStringList(confirmed) && confirmed.includes('effort'))
      ? optionLabel(current.effort) : null)
  )
  const used = options.contextUsage?.current?.used
  const tokens = used?.kind === 'report' && Number.isSafeInteger(used.usedTokens) && used.usedTokens >= 0
    ? used.usedTokens : null
  const percent = ['report', 'percentage'].includes(used?.kind) &&
    Number.isFinite(used.percentage) && used.percentage >= 0 ? Math.round(used.percentage) : null
  if (!model && tokens === null && percent === null) return null
  return { model, effort, tokens, percent }
}

export function createSessionDetailsReader(rpc = callLocalRuntime) {
  const cache = new Map()

  return async function readSessionDetails(rows) {
    const targets = rows.filter(row => typeof row.chatSessionId === 'string' && row.chatSessionId && chatPaneKey(row.chatSessionId) === row.chatPaneKey)
    if (targets.length === 0) return new Map()

    const runtimeId = verifiedRuntimeId(await rpc('status.get', {}, { timeout: requestTimeout }).catch(() => null))
    if (!runtimeId) return new Map()
    const now = Date.now()
    for (const [key, entry] of cache) {
      if (now >= entry.until) cache.delete(key)
    }
    const result = new Map()
    async function readTarget({ workspaceId, chatSessionId }) {
      const key = runtimeId + ':' + chatSessionId
      let entry = cache.get(key)
      if (!entry) {
        const request = rpc('agentSession.options', { sessionId: chatSessionId }, {
          runtimeId, timeout: requestTimeout
        }).then(sessionDetails).catch(() => null)
        entry = { request, until: now + refreshInterval }
        cache.set(key, entry)
      }
      result.set(workspaceId, await entry.request)
    }
    for (let offset = 0; offset < targets.length; offset += maxConcurrentReads) {
      await Promise.all(targets.slice(offset, offset + maxConcurrentReads).map(readTarget))
    }
    return result
  }
}
