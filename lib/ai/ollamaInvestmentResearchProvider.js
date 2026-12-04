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

export function createOllamaInvestmentResearchProvider({ model, digest, cpuOnlyLocalRuntimeApproved, port = 11434, fetchImpl = globalThis.fetch } = {}) {
  if (cpuOnlyLocalRuntimeApproved !== true || !Number.isSafeInteger(port) || port < 1024 || port > 65_535 || typeof model !== 'string'
    || !/^[\w.-]+(?:\/[\w.-]+)?:[\w.-]+$/.test(model) || model.length > 96 || /(?:^|[:._/-])cloud(?:$|[:._/-])/i.test(model)
    || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) || typeof fetchImpl !== 'function') return null

  const origin = `http://127.0.0.1:${port}`
  return Object.freeze({
    provider: 'ollama-local',
    model,
    enforcesStructuredOutputTokenCap: true,
    async generateStructured({ prompt, requestCategory, signal, maxOutputTokens } = {}) {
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
          format: prompt.outputSchema, stream: false, think: false, keep_alive: 0,
          options: { num_predict: maxOutputTokens, num_gpu: 0, temperature: 0 } }),
      }))
      if (reply.model !== model || reply.done !== true || reply.done_reason !== 'stop' || reply.message?.role !== 'assistant'
        || typeof reply.message.content !== 'string' || reply.message.tool_calls?.length
        || !Number.isSafeInteger(reply.eval_count) || reply.eval_count < 1 || reply.eval_count > maxOutputTokens) {
        throw new Error('INVALID_LOCAL_MODEL_OUTPUT')
      }
      return JSON.parse(reply.message.content)
    },
  })
}
