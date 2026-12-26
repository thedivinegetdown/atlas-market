import { createServer } from 'node:http'
import { appendFile, readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import pg from 'pg'
import { createNetlifyIdentityAuthAdapter } from '../../lib/auth/authenticationProvider.js'
import { createAtlasAiChatHandler } from '../../netlify/functions/atlas-ai-chat.js'
import { createCsrfTokenHandler } from '../../netlify/functions/csrf-token.js'
import { createSessionStatusHandler } from '../../netlify/functions/session-status.js'
import { extractBearerOrCookieToken } from '../../netlify/functions/_shared/authApi.js'
import { openRetainedResearch } from './retainedResearch.mjs'

const root = fileURLToPath(new URL('../../',import.meta.url))
const traffic = 'http://localhost:54429'
const identity = 'https://atlas-market.netlify.app/.netlify/identity'
const model = 'qwen3-vl:4b-instruct'
const digest = '84f7ed8042fa7cdbd902f7dcb7d0370e032095047cc3244179f263b77b5bc318'
const org = 'org-atlas-local'
const allow = new Set(['AAPL','AMAT','TXN','GOOGL'])
const identityRoutes = { '/token':'POST', '/user':'GET', '/logout':'POST', '/settings':'GET' }
const functions = { csrf: '/.netlify/functions/csrf-token', session: '/.netlify/functions/session-status', ai: '/.netlify/functions/atlas-ai-chat' }
const work = join(root,'.netlify','atlas-desktop')
const output = join(work,'ui')
const expiry = new Date(Math.min(Date.now()+30*60_000,
  Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth()+1,1)-10_000)).toISOString()
const config = { URL:traffic,NODE_ENV:'development',ATLAS_AUTH_MODE:'netlify-identity' }
const media = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'}
const pool = new pg.Pool({ host:'127.0.0.1',port:26924,user:'atlas_research_test',database:'atlas_research_test',
  password:'',ssl:false,max:2,connectionTimeoutMillis:2000 })
const repository = { connected:true,query:(...args)=>pool.query(...args) }
const provider = createNetlifyIdentityAuthAdapter({identityUrl:identity,
  fetchImpl:(url,options)=>fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(8000)})})
let ownerId
let runningRequest = false
const approvalReference = `desktop-${randomUUID()}`
const observations = []
const auditPath = join(work,'browser-observations.json')

async function reportDesktopFailure(stage, error) {
  const code = ['ERR_INVALID_ARG_TYPE','ERR_HTTP_INVALID_STATUS_CODE','ERR_INVALID_CHAR','ENOENT','EACCES'].includes(error?.code)
    ? error.code : ['TypeError','SyntaxError','ReferenceError','RangeError'].includes(error?.name) ? error.name : 'DESKTOP_FAILURE'
  const location = typeof error?.stack==='string' ? error.stack.match(/\/(atlas-desktop\/server\.mjs|netlify\/functions\/[^\s:]+):(\d+):\d+/)?.slice(1) : undefined
  const missing = error?.name==='ReferenceError' ? /^([a-zA-Z_$][\w$]*) is not defined$/.exec(error.message)?.[1] : undefined
  await appendFile(join(work,'desktop-failures.jsonl'),JSON.stringify({stage,code,location,missing})+'\n').catch(()=>{})
}

async function authenticate(request) {
  const result = await provider.authenticate(request)
  if (!result.ok || result.user.role!=='owner' || (ownerId && result.user.id!==ownerId)) return {ok:false}
  ownerId = result.user.id
  return result
}

const options = {env:config,allowedOrigins:[traffic],authProvider:{authenticate},repositoryFactory:()=>repository,
  logger:{info(){},warn(){},error(){}}}
const csrf = createCsrfTokenHandler(options)
const session = createSessionStatusHandler(options)

function json(res,status,body) {
  res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'})
  res.end(JSON.stringify(body))
}

async function readBody(req) {
  const parts=[]
  let size=0
  for await (const chunk of req) {
    size+=chunk.length
    if(size>16_384) throw Error('Body too large')
    parts.push(chunk)
  }
  return Buffer.concat(parts).toString('utf8')
}

async function main() {
  const start = performance.now()
  const retained = await openRetainedResearch(root)
  await pool.query('SELECT 1 FROM atlas_operator_actions LIMIT 1')
  await build({root:join(root,'scripts','atlas-desktop'),configFile:false,envFile:false,publicDir:false,plugins:[react()],
    build:{outDir:output,emptyOutDir:true},logLevel:'error'})
  const started = Math.round(performance.now()-start)

  const server = createServer(async (req,res)=>{
    let stage = 'origin'
    try {
      if (req.headers.host!=='localhost:54429' || (req.headers.origin && req.headers.origin!==traffic)
        || req.headers['sec-fetch-site']==='cross-site') return json(res,403,{error:'Desktop origin denied'})
      const url = new URL(req.url,traffic)
      if (url.origin!==traffic) return json(res,403,{error:'Desktop origin denied'})
      const path = url.pathname
      if (path.startsWith('/.netlify/identity/')) {
        stage = 'identity-proxy'
        const endpoint = path.slice('/.netlify/identity'.length)
        if (!Object.hasOwn(identityRoutes,endpoint)||req.method!==identityRoutes[endpoint]||url.search) return json(res,404,{error:'Desktop Identity route unavailable'})
        if (req.method==='POST' && req.headers.origin!==traffic) return json(res,403,{error:'Desktop origin required'})
        const authorization=req.headers.authorization
        const headers = {accept:'application/json',...(authorization?{authorization}:{}),...(req.headers['content-type']?{'content-type':req.headers['content-type']}:{})}
        const body = req.method==='POST' ? await readBody(req) : undefined
        const upstream = await fetch(identity+endpoint,{method:req.method,headers,body,redirect:'error',signal:AbortSignal.timeout(8000)})
        const payload = Buffer.from(await upstream.arrayBuffer())
        if(payload.length>131_072) return json(res,502,{error:'Identity response unavailable'})
        res.writeHead(upstream.status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'})
        res.end(payload)
        return
      }
      const event = { httpMethod:req.method,rawUrl:traffic+path+url.search,headers:req.headers,queryStringParameters:Object.fromEntries(url.searchParams) }
      if(path==='/desktop-research' && req.method==='GET' && !url.search) {
        const verified=await authenticate({token:extractBearerOrCookieToken(event)})
        return verified.ok ? json(res,200,retained.comparison) : json(res,401,{error:'Owner sign-in required'})
      }
      if (Object.values(functions).includes(path)) {
        stage = 'protected-route'
        let invoke = path===functions.csrf ? csrf : session
        if (path===functions.ai) {
          if(req.method!=='POST'||Date.now()>=Date.parse(expiry)) return json(res,403,{error:'Desktop approval expired or method unsupported'})
          if(runningRequest) return json(res,429,{error:'One desktop research request is already running'})
          stage = 'owner-verification'
          const verified=await authenticate({token:extractBearerOrCookieToken(event)})
          if(!verified.ok) return json(res,401,{error:'Owner sign-in required'})
          stage = 'dossier-request'
          event.body=await readBody(req)
          const request=JSON.parse(event.body)
          const symbols=request.symbols??[request.symbol]
          if(request.requestCategory!=='investment_research'||request.focus!=='dossier'||!Array.isArray(symbols)
            ||!symbols.every(symbol=>allow.has(symbol))) return json(res,400,{error:'Select a supported investment dossier'})
          const approved={ enabled:true,cpuOnlyLocalRuntimeApproved:true,reference:approvalReference,organizationId:org,ownerUserId:ownerId,
            expiresAt:expiry,timeoutMs:10000,dossierTimeoutMs:60000,maxOutputTokens:600,dailyRequests:8,monthlyRequests:8,model,digest,port:11583,cpuThreads:4 }
          invoke=createAtlasAiChatHandler({...options, fundamentalService:retained.fundamentalService,
            env:{...config,ATLAS_LOCAL_INVESTMENT_RESEARCH_PILOT:JSON.stringify(approved)},
            organizationMembershipRepository:{getMembership:async (organizationId,userId)=>organizationId===org&&userId===ownerId
              ? {organizationId,userId,role:'owner',status:'active'} : null}})
          if(runningRequest) return json(res,429,{error:'One desktop research request is already running'})
          runningRequest=true
          try {
            stage = 'dossier-handler'
            const result=await invoke(event)
            stage = 'dossier-response'
            const output=JSON.parse(result.body).data?.investmentResearchAdvisory
            if(output?.execution) {
              observations.push({symbols,status:output.status,reason:output.reason,execution:output.execution,
                dossier:output.dossier, evidenceAsOf:output.evidenceAsOf,authenticated:true})
              await writeFile(auditPath,JSON.stringify({startupMs:started,observations},null,2))
            }
            res.writeHead(result.statusCode,result.headers)
            res.end(result.body)
          } finally {runningRequest=false}
          return
        }
        const result=await invoke(event)
        res.writeHead(result.statusCode,result.headers)
        res.end(result.body)
        return
      }
      if (req.method!=='GET'||(path!=='/'&&!/^\/assets\/[a-zA-Z0-9_.-]+$/.test(path))) return json(res,404,{error:'Desktop route unavailable'})
      stage = 'desktop-asset'
      const file=resolve(output,path==='/'?'index.html':path.slice(1))
      if(!(await stat(file)).isFile()) return json(res,404,{error:'Desktop asset unavailable'})
      const asset=await readFile(file)
      res.writeHead(200,{'content-type':media[extname(file)]??'application/octet-stream','cache-control':'no-store',
        'x-content-type-options':'nosniff','referrer-policy':'no-referrer',
        'content-security-policy':"default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"})
      res.end(asset)
    } catch (error) {
      await reportDesktopFailure(stage,error)
      if(!res.headersSent) json(res,503,{error:'Atlas desktop request unavailable'});else res.end()
    }
  })
  server.requestTimeout=20_000
  server.listen(54429,'127.0.0.1',()=>console.log(`Atlas desktop ready at ${traffic} in ${started} ms. Approval expires ${expiry}.`))
  server.once('error',()=>{console.error('Desktop loopback startup failed.');process.exitCode=1;void pool.end()})
  setTimeout(()=>{server.close();server.closeAllConnections();void pool.end()},Math.max(1,Date.parse(expiry)-Date.now())).unref()
}

main().catch(()=>{console.error('Atlas desktop prerequisites failed. Check retained evidence and the isolated local database.');process.exitCode=1;void pool.end()})
