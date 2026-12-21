import { describe, expect, it, vi } from 'vitest'
import { createLongTermDiscoveryJobsHandler } from '../netlify/functions/long-term-discovery-jobs.js'
import { createLongTermOpportunityDiscoveryHandler } from '../netlify/functions/long-term-opportunity-discovery.js'
import { issueCsrfToken } from '../lib/security/csrfProtection.js'
import { readDiscoveryApproval } from '../lib/discovery/discoveryActivation.js'
import { runApprovedDiscovery } from '../scripts/run-long-term-discovery.mjs'

const NOW = '2026-12-20T12:00:00Z'
const runId = '76f02ebc-4827-4a73-81ac-589efe2ac930'
const user = { id: 'netlify-identity:owner-a', status: 'active' }
const session = { id: 'session-a', userId: user.id, status: 'active', expiresAt: '2099-01-01T00:00:00Z' }
const allowance = { approved: true, quotesPerMinute: 0, quotesPerDay: 0, secPerMinute: 6, secPerDay: 220 }
const env = { NODE_ENV: 'test', LIVE_BROKER_EXECUTION: 'NEVER', TRADING_MODE: 'paper', SEC_USER_AGENT: 'Atlas Fixture fixture@example.invalid',
  ATLAS_DISCOVERY_APPROVAL: JSON.stringify({ enabled: true, reference: 'test', expiresAt: '2026-12-21T12:00:00Z', providerAllowance: allowance }) }
const run = { runId, status: 'queued' }
function options(role = 'owner') {
  return { env, clock: () => NOW, authProvider: { authenticate: async () => ({ ok: true, user, session }) },
    authorizationService: { assert: () => ({ allowed: true }) }, organizationMembershipRepository: { getMembership: async () => ({ organizationId: 'org-a', userId: user.id, role, status: 'active' }) },
    repositoryFactory: () => ({ end: vi.fn() }), logger: { info: vi.fn(), error: vi.fn() },
    discoveryRepository: { ready: vi.fn(async () => true), get: vi.fn(async () => run), start: vi.fn(async () => run), control: vi.fn(async () => ({ ...run, status: 'paused' })) } }
}
const headers = { authorization: 'Bearer test-session', 'content-type': 'application/json', 'x-csrf-token': issueCsrfToken({ bearerToken: 'test-session', user, session }).token }
const get = (organizationId = 'org-a') => ({ httpMethod: 'GET', headers, queryStringParameters: { organizationId } })
const post = (body = {}) => ({ httpMethod: 'POST', headers, body: JSON.stringify({ organizationId: 'org-a', operation: 'start', runId, expectedRunId: null, confirmed: true, maxSecRequests: 220, frequencyHours: null, ...body }) })

describe('durable discovery approval and Owner API', () => {
  it('requires a scoped authenticated Owner, CSRF and explicit consent to control investment notifications', async () => {
    const configured=options()
    configured.env={...env,ATLAS_DISCOVERY_APPROVAL:JSON.stringify({...JSON.parse(env.ATLAS_DISCOVERY_APPROVAL),weeklyRecurring:true,providerAllowance:{...allowance,secPerMinute:2}})}
    Object.assign(configured.discoveryRepository,{readyRecurring:vi.fn(async()=>true),weeklyAuthorization:vi.fn(async()=>true),
      readyNotifications:vi.fn(async()=>true),notificationStatus:vi.fn(async()=>({enabled:false})),controlNotifications:vi.fn(async()=>({enabled:true}))})
    const handler=createLongTermDiscoveryJobsHandler(configured)
    const request=(overrides={})=>({httpMethod:'POST',headers,body:JSON.stringify({organizationId:'org-a',operation:'enable-notifications',runId,confirmed:true,...overrides})})
    expect(JSON.parse((await handler(get())).body).data).toMatchObject({notificationMonitoringAvailable:true,notificationMonitoring:{enabled:false}})
    expect((await handler({...request(),headers:{'content-type':'application/json'}})).statusCode).toBe(401)
    expect((await handler({...request(),headers:{authorization:headers.authorization,'content-type':'application/json'}})).statusCode).toBe(403)
    expect((await handler(request({organizationId:'org-b'}))).statusCode).toBe(403)
    expect((await handler(request({confirmed:false}))).statusCode).toBe(400)
    expect((await handler(request({userId:'other'}))).statusCode).toBe(400)
    expect((await createLongTermDiscoveryJobsHandler({...configured,organizationMembershipRepository:options('admin').organizationMembershipRepository})(request())).statusCode).toBe(403)
    expect((await createLongTermDiscoveryJobsHandler({...configured,clock:()=> '2026-12-22T00:00:00Z'})(request())).statusCode).toBe(503)
    expect(configured.discoveryRepository.controlNotifications).not.toHaveBeenCalled()
    expect((await handler(request())).statusCode).toBe(200)
    expect(configured.discoveryRepository.controlNotifications).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({scope:{organizationId:'org-a',userId:user.id,teamWorkspaceId:null},ownerConfirmed:true,runId}))
    expect((await createLongTermDiscoveryJobsHandler({...configured,clock:()=> '2026-12-22T00:00:00Z'})(request({operation:'disable-notifications'}))).statusCode).toBe(200)
    configured.discoveryRepository.readyNotifications.mockResolvedValue(false)
    expect((await handler(request())).statusCode).toBe(503)
  })
  it('requires the weekly authorization, migrated schema and exact weekly limits before Owner enrollment', async () => {
    const configured = options()
    configured.env = { ...env, ATLAS_DISCOVERY_APPROVAL: JSON.stringify({ ...JSON.parse(env.ATLAS_DISCOVERY_APPROVAL), weeklyRecurring: true,
      providerAllowance: { ...allowance, secPerMinute: 2 } }) }
    configured.discoveryRepository.readyRecurring = vi.fn(async () => true)
    configured.discoveryRepository.weeklyAuthorization = vi.fn(async () => true)
    configured.discoveryRepository.get.mockResolvedValue({ ...run, schedule:{enabled:true,frequencyHours:156} })
    const handler = createLongTermDiscoveryJobsHandler(configured)
    expect(JSON.parse((await handler(get())).body).data).toMatchObject({ weeklyRecurring: true, runnerAuthorized: true,
      nextExpectedExecution: '2026-12-21T11:00:00.000Z' })
    expect((await handler(post({ frequencyHours: 168 }))).statusCode).toBe(400)
    expect((await handler(post({ frequencyHours: 156, maxSecRequests: 4 }))).statusCode).toBe(400)
    expect((await handler(post({ frequencyHours: 156 }))).statusCode).toBe(200)
    expect(configured.discoveryRepository.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ frequencyHours:156,maxSecRequests:220 }))
    expect((await handler(post({ operation:'disable', expectedRunId:undefined, confirmed:undefined, maxSecRequests:undefined, frequencyHours:undefined }))).statusCode).toBe(200)
    expect(configured.discoveryRepository.control).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ weeklyRecurring:true,operation:'disable' }))
    expect((await runApprovedDiscovery({ env:configured.env,clock:()=>NOW,repositoryFactory:()=>{throw Error('Must not open database')} })).status).toBe('DISABLED')
    configured.discoveryRepository.readyRecurring.mockResolvedValue(false)
    expect(JSON.parse((await handler(get())).body).data).toMatchObject({enabled:false,schemaReady:false})
  })
  it('requires authenticated, CSRF-protected Owner confirmation of the bounded SEC-only adjustment', async () => {
    const configured = options()
    configured.env = { ...env, ATLAS_DISCOVERY_APPROVAL: JSON.stringify({ ...JSON.parse(env.ATLAS_DISCOVERY_APPROVAL), weeklyRecurring:true,
      providerAllowance:{...allowance,secPerMinute:2} }) }
    configured.discoveryRepository.readyRecurring = vi.fn(async()=>true)
    configured.discoveryRepository.weeklyAuthorization = vi.fn(async()=>true)
    configured.discoveryRepository.authorizeSecBudget = vi.fn(async()=>({status:'INCREASED'}))
    const request = (overrides={}) => ({httpMethod:'POST',headers,body:JSON.stringify({organizationId:'org-a',operation:'authorize-sec-budget',runId,confirmed:true,maxSecRequests:220,...overrides})})
    const handler = createLongTermDiscoveryJobsHandler(configured)
    expect((await handler({...request(),headers:{'content-type':'application/json'}})).statusCode).toBe(401)
    expect((await handler({...request(),headers:{authorization:headers.authorization,'content-type':'application/json'}})).statusCode).toBe(403)
    expect((await handler(request({organizationId:'org-b'}))).statusCode).toBe(403)
    for (const invalid of [{confirmed:false},{maxSecRequests:221},{quotesPerDay:1},{userId:'other'}]) expect((await handler(request(invalid))).statusCode).toBe(400)
    const admin = createLongTermDiscoveryJobsHandler({...configured,organizationMembershipRepository:options('admin').organizationMembershipRepository})
    expect((await admin(request())).statusCode).toBe(403)
    expect((await createLongTermDiscoveryJobsHandler({...configured,clock:()=> '2026-12-22T00:00:00Z'})(request())).statusCode).toBe(503)
    expect(configured.discoveryRepository.authorizeSecBudget).not.toHaveBeenCalled()
    expect(JSON.parse((await handler(request())).body).data).toMatchObject({secBudgetAdjustment:{status:'INCREASED'},run})
    expect(configured.discoveryRepository.authorizeSecBudget).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({scope:{organizationId:'org-a',userId:user.id,teamWorkspaceId:null},runId,maxSecRequests:220,ownerConfirmed:true}))
    configured.discoveryRepository.authorizeSecBudget.mockResolvedValue(null)
    expect((await handler(request())).statusCode).toBe(409)
  })
  it('defaults to browser-only mode and never opens persistence from the private worker without approval', async () => {
    const factory = vi.fn()
    expect(await runApprovedDiscovery({ env: {}, repositoryFactory: factory })).toEqual({ status: 'DISABLED' })
    expect(factory).not.toHaveBeenCalled()
    const configured = options()
    const handler = createLongTermDiscoveryJobsHandler({ ...configured, env: {} })
    expect(JSON.parse((await handler(get())).body).data).toMatchObject({ mode: 'BROWSER', enabled: false, run: null })
    expect(configured.discoveryRepository.ready).not.toHaveBeenCalled()
    expect(readDiscoveryApproval({ ...env, LIVE_BROKER_EXECUTION: 'YES' }, Date.parse(NOW))).toBeNull()
    expect(readDiscoveryApproval(env, Date.parse('2026-12-22T00:00:00Z'))).toBeNull()
  })

  it('checks authentication, role, organization and CSRF before enrollment; accepts only bounded Owner-confirmed settings', async () => {
    const configured = options()
    const handler = createLongTermDiscoveryJobsHandler(configured)
    expect((await handler({ ...get(), headers: {} })).statusCode).toBe(401)
    expect((await handler(get('org-b'))).statusCode).toBe(403)
    expect((await createLongTermDiscoveryJobsHandler(options('viewer'))(get())).statusCode).toBe(403)
    expect((await handler({ ...post(), headers: { authorization: headers.authorization, 'content-type': 'application/json' } })).statusCode).toBe(403)
    expect((await handler(post({ confirmed: false }))).statusCode).toBe(400)
    expect((await handler(post({ maxSecRequests: 221 }))).statusCode).toBe(400)
    expect((await handler(post({ frequencyHours: 1 }))).statusCode).toBe(400)
    expect((await handler(post({ userId: 'another-owner' }))).statusCode).toBe(400)
    expect(configured.discoveryRepository.start).not.toHaveBeenCalled()
    expect((await handler(post({ frequencyHours: 24 }))).statusCode).toBe(200)
    expect(configured.discoveryRepository.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ scope: { organizationId: 'org-a', userId: user.id, teamWorkspaceId: null }, runId, frequencyHours: 24 }))
    expect((await handler(get())).statusCode).toBe(200)
    expect((await handler({ ...post(), body: JSON.stringify({ organizationId: 'org-a', operation: 'pause', runId }) })).statusCode).toBe(200)
  })

  it('fails closed on missing schema or expired approval and disables the direct screening bypass when configured', async () => {
    const configured = options()
    configured.discoveryRepository.ready.mockResolvedValue(false)
    const handler = createLongTermDiscoveryJobsHandler(configured)
    expect(JSON.parse((await handler(get())).body).data).toMatchObject({ mode: 'DURABLE', enabled: false, schemaReady: false })
    expect((await handler(post())).statusCode).toBe(503)
    configured.discoveryRepository.ready.mockResolvedValue(true)
    const expired = createLongTermDiscoveryJobsHandler({ ...configured, clock: () => '2026-12-22T00:00:00Z' })
    expect((await expired(post())).statusCode).toBe(503)
    const readScreeningPacket = vi.fn()
    const legacy = createLongTermOpportunityDiscoveryHandler({ ...configured, fundamentalService: { readScreeningPacket } })
    expect((await legacy({ ...get(), queryStringParameters: { organizationId: 'org-a', mode: 'screen', universe: 'top100', offset: '0' } })).statusCode).toBe(409)
    expect(readScreeningPacket).not.toHaveBeenCalled()
  })
})
