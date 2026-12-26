const MAX_RESPONSE_BYTES = 64 * 1024
const MAX_PROMPT_CHARACTERS = 8_000

async function readLocalJson(response) {
  if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('application/json')) {
    throw new Error('LOCAL_MODEL_UNAVAILABLE')
  }
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES) throw new Error('LOCAL_MODEL_RESPONSE_TOO_LARGE')
      chunks.push(value)
    }
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
  return JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
}

export function createOllamaInvestmentResearchProvider({ model, digest, cpuOnlyLocalRuntimeApproved, port = 11434, fetchImpl = globalThis.fetch, retainDedicatedModel = false, cpuThreads = 8 } = {}) {
  if (cpuOnlyLocalRuntimeApproved !== true || !Number.isSafeInteger(port) || port < 1024 || port > 65_535 || typeof model !== 'string'
    || !/^[\w.-]+(?:\/[\w.-]+)?:[\w.-]+$/.test(model) || model.length > 96 || /(?:^|[:._/-])cloud(?:$|[:._/-])/i.test(model)
    || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) || typeof fetchImpl !== 'function') return null

  const origin = `http://127.0.0.1:${port}`
  const retainModel = port !== 11434 && retainDedicatedModel === true
  if (retainModel && (!Number.isSafeInteger(cpuThreads) || cpuThreads < 2 || cpuThreads > 8)) return null
  return Object.freeze({
    provider: 'ollama-local',
    model,
    enforcesStructuredOutputTokenCap: true,
    async generateStructured({ prompt, requestCategory, signal, maxOutputTokens, onMetrics } = {}) {
      if (requestCategory !== 'investment_research' || !signal || signal.aborted
        || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 600
        || typeof prompt?.system !== 'string' || prompt.outputSchema?.type !== 'object') throw new Error('INVALID_LOCAL_MODEL_REQUEST')
      const evidence = JSON.stringify(prompt.context)
      if (!evidence || JSON.stringify(prompt).length > MAX_PROMPT_CHARACTERS) throw new Error('INVALID_LOCAL_MODEL_REQUEST')
      const requestOptions = { signal, redirect: 'error' }
      const catalog = await readLocalJson(await fetchImpl(`${origin}/api/tags`, requestOptions))
      const matches = Array.isArray(catalog.models) ? catalog.models.filter((item) => item?.model === model) : []
      const installed = matches[0]
      if (matches.length !== 1 || installed.digest !== digest || installed.remote_host || installed.remote_model
        || !Number.isFinite(installed.size) || installed.size <= 0) throw new Error('LOCAL_MODEL_IDENTITY_MISMATCH')

      const reply = await readLocalJson(await fetchImpl(`${origin}/api/chat`, {
        ...requestOptions, method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'system', content: prompt.system }, { role: 'user', content: evidence }],
          format: prompt.outputSchema, stream: false, think: false, keep_alive: retainModel ? '120s' : 0,
          options: { num_predict: maxOutputTokens, num_gpu: 0, temperature: 0, ...(retainModel ? { num_thread: cpuThreads } : {}) } }),
      }))
      if (reply.model !== model || reply.done !== true || reply.done_reason !== 'stop' || reply.message?.role !== 'assistant'
        || typeof reply.message.content !== 'string' || reply.message.tool_calls?.length
        || !Number.isSafeInteger(reply.eval_count) || reply.eval_count < 1 || reply.eval_count > maxOutputTokens) {
        throw new Error('INVALID_LOCAL_MODEL_OUTPUT')
      }
      const output = JSON.parse(reply.message.content)
      if (typeof onMetrics === 'function') {
        const durationMs = value => Number.isSafeInteger(value) && value >= 0 ? value / 1e6 : null
        onMetrics({outputTokens:reply.eval_count,promptTokens:Number.isSafeInteger(reply.prompt_eval_count) && reply.prompt_eval_count >= 0 ? reply.prompt_eval_count : null,
          runtimeDurationMs:durationMs(reply.total_duration),loadDurationMs:durationMs(reply.load_duration),generationDurationMs:durationMs(reply.eval_duration),
          ...(Number.isSafeInteger(reply.prompt_eval_duration) ? {promptDurationMs:durationMs(reply.prompt_eval_duration)} : {})})
      }
      return output
    },
  })
}
