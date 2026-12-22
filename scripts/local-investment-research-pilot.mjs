/**
 * Local-only genuine model acceptance using retained SEC evidence.
 * A separately verified CPU-only loopback runtime and an isolated research
 * database must already be running. This script never starts a model service,
 * opens production connections, acquires provider evidence or enables AI in Atlas.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import pg from 'pg'
import { buildInvestmentResearchAdvisory } from '../lib/ai/investmentResearchAdvisory.js'
import { createInvestmentResearchRuntime, createInvestmentResearchUsageReservation } from '../lib/ai/investmentResearchRuntime.js'
import { readLocalInvestmentResearchPilot } from '../lib/ai/localInvestmentResearchPilot.js'
import { createOllamaInvestmentResearchProvider } from '../lib/ai/ollamaInvestmentResearchProvider.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { getFundamentalResearchIdentity } from '../lib/research/fundamentalIssuerRegistry.js'
import { buildFilingDocumentEvidence } from '../lib/research/filingDocumentEvidence.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const retained = join(root, '.netlify', 'valuation-expansion-evidence')
const tenantContext = { organizationId: 'isolated-fixture-org', userId: 'isolated-fixture-owner' }
const MAX_CALLS = 12
const plan = [
  {symbol:'AAPL',focus:'business_quality'}, {symbol:'AAPL',focus:'valuation'}, {symbol:'AAPL',focus:'thesis'},
  {symbol:'AMAT',focus:'business_quality'}, {symbol:'AMAT',focus:'valuation'},
  {symbol:'TXN',focus:'valuation'}, {symbol:'TXN',focus:'risks'},
  {symbol:'GOOGL',focus:'business_quality'}, {symbol:'GOOGL',focus:'valuation'}, {symbol:'GOOGL',focus:'invalidation'},
  {symbols:['AMAT','TXN'],focus:'comparison'}, {symbols:['AAPL','GOOGL'],focus:'comparison'},
]

function readJson(path) { return JSON.parse(readFileSync(path,'utf8')) }

function retainedEvidenceService() {
  const apple = readJson(join(root,'.netlify','local-aapl-filing-thesis-acceptance.json'))
  const source = readFileSync(join(root,'.netlify','local-aapl-filing-thesis-source.html'),'utf8')
  const appleDocument = buildFilingDocumentEvidence({
    identity:getFundamentalResearchIdentity('AAPL'),filing:apple.packet.filings.latest10K,
    documentResult:{ok:true,sourceUrl:apple.filing.filing.sourceUrl,retrievedAt:apple.filing.retrievedAt,text:source},
  })
  if (appleDocument.documentSha256 !== apple.filing.documentSha256) throw new Error('RETAINED_FILING_DIGEST_MISMATCH')
  const raw = Object.fromEntries(['AMAT','TXN','GOOGL'].map(symbol=>[symbol,readJson(join(retained,symbol+'.json'))]))
  const historicalTime = readJson(join(retained,'screen-replay.json')).now
  const broadService = createFundamentalEvidenceService({clock:()=>historicalTime,secClient:{
    async readIssuer(identity) {
      if (!raw[identity.symbol]) throw new Error('RETAINED_ISSUER_MISSING')
      return raw[identity.symbol].acquisition
    },
    async readFilingDocument(identity,filing) {
      const document=raw[identity.symbol]?.documents[filing.form]
      if (!document?.ok || document.filing.accessionNumber!==filing.accessionNumber) throw new Error('RETAINED_FILING_MISSING')
      return document
    },
  }})
  return { async readInvestmentAdvisoryEvidence(symbol) {
    return symbol==='AAPL' ? {fundamentalEvidence:apple.packet,filingDocumentEvidence:appleDocument}
      : broadService.readInvestmentAdvisoryEvidence(symbol)
  } }
}

async function main() {
  let requestUrl
  try { requestUrl = new URL('/.netlify/functions/atlas-ai-chat', process.env.URL).href } catch { throw new Error('APPROVED_LOCAL_ORIGIN_REQUIRED') }
  const activation = readLocalInvestmentResearchPilot(process.env,requestUrl)
  if (!activation || activation.approval.organizationId!==tenantContext.organizationId || activation.approval.ownerUserId!==tenantContext.userId
    || Date.parse(activation.approval.expiresAt)<=Date.now()) throw new Error('ISOLATED_PILOT_APPROVAL_REQUIRED')
  const origin = 'http://127.0.0.1:' + activation.ollama.port
  let attempts = 0
  const provider = createOllamaInvestmentResearchProvider({...activation.ollama,fetchImpl:async(input,options)=>{
    if (input!==origin+'/api/tags' && input!==origin+'/api/chat') throw new Error('LOCAL_TRANSPORT_ONLY')
    if (input.endsWith('/api/chat')) {
      if (attempts>=MAX_CALLS) throw new Error('PILOT_LIMIT_EXHAUSTED')
      attempts++
    }
    return fetch(input,options)
  }})
  if (!provider) throw new Error('APPROVED_MODEL_REQUIRED')
  // Fixed disposable local role and database. No production URL or credential can be supplied.
  const pool = new pg.Pool({host:'127.0.0.1',port:26924,user:'atlas_research_test',database:'atlas_research_test',password:'',ssl:false,max:1,connectionTimeoutMillis:2000})
  const output = {classification:'LOCAL_PILOT_ATTEMPT_ON_HISTORICAL_PUBLIC_EVIDENCE',model:activation.ollama.model,digest:activation.ollama.digest,results:[]}
  const resultPath = join(root,'.netlify','local-ai-genuine-pilot-result.json')
  try {
    await pool.query('SELECT 1')
    const fundamentalService = retainedEvidenceService()
    const runtime = createInvestmentResearchRuntime({...activation,provider,reserveUsage:createInvestmentResearchUsageReservation({
      database:{connected:true,query:(...args)=>pool.query(...args)},
    })})
    if (!runtime) throw new Error('PILOT_APPROVAL_CONTRACT_REJECTED')
    for (const request of plan) {
      const result = await buildInvestmentResearchAdvisory({...request,tenantContext,fundamentalService,runtime})
      output.results.push({request,result})
      output.attemptedModelRequests=attempts
      output.acceptedModelResponses=output.results.filter(entry=>entry.result.status==='AVAILABLE').length
      writeFileSync(resultPath,JSON.stringify(output,null,2))
      console.log(JSON.stringify({request,status:result.status,reason:result.reason,execution:result.execution??null,attempts}))
      if (result.status!=='AVAILABLE') { process.exitCode=1;break }
    }
  } finally { await pool.end() }
}

main().catch(error=>{
  // Never print connection details or raw provider messages.
  const known=['APPROVED_LOCAL_ORIGIN_REQUIRED','ISOLATED_PILOT_APPROVAL_REQUIRED','APPROVED_MODEL_REQUIRED','RETAINED_FILING_DIGEST_MISMATCH','PILOT_APPROVAL_CONTRACT_REJECTED']
  console.error(known.includes(error?.message)?error.message:'ISOLATED_PILOT_UNAVAILABLE')
  process.exitCode=1
})
