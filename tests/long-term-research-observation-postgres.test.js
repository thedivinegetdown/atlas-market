import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { createHash, randomUUID } from 'node:crypto'
import { MIGRATIONS } from '../lib/db/migrations.js'
import { createLongTermRecommendationRepository } from '../lib/intelligence/longTermRecommendationRepository.js'
import { createPostgresRepository } from '../lib/db/postgresRepository.js'
import { createInvestmentAccountContextRepository } from '../lib/investment/investmentAccountContextRepository.js'
import { createInvestmentThesisRepository } from '../lib/research/investmentThesisRepository.js'
import { normalizeOwnerPortfolioInput } from '../lib/investment/ownerPortfolioInput.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'
import { createBroadMarketScreen } from '../lib/discovery/investmentResearchScreen.js'
import { buildFundamentalEvidencePacket } from '../lib/research/fundamentalEvidencePacket.js'
import { buildFilingDocumentEvidence } from '../lib/research/filingDocumentEvidence.js'
import { buildStructuredInvestmentThesis } from '../lib/research/investmentThesisEngine.js'
import { buildValuationAnalysis } from '../lib/research/valuationEngine.js'
import { getValuationAssumptions } from '../lib/research/valuationAssumptions.js'
import { getFundamentalResearchIdentity } from '../lib/research/fundamentalIssuerRegistry.js'
import { buildLongTermDecisionIntelligence } from '../lib/intelligence/longTermDecisionIntelligence.js'
import { LONG_TERM_ACTION_POLICY } from '../lib/intelligence/longTermActionPolicy.js'
import { buildLongTermRecommendationEvidence } from '../lib/intelligence/longTermRecommendationEvidence.js'
import { applyComparableForwardPerformance, buildLongTermForwardObservation, summarizeLongTermForwardPrices } from '../lib/intelligence/longTermRecommendationBenchmark.js'
import { evaluateLongTermTotalReturn } from '../lib/intelligence/longTermTotalReturn.js'
import { AS_TRADED, CORPORATE_ACTION_EVIDENCE_VERSION } from '../lib/intelligence/corporateActionEvidence.js'
import { acquisitionFixture, COMPARISON_FIXTURE_NOW } from './fixtures/comparativeResearchFixtures.js'
import { appleAnnualFilingHtmlFixture } from './fixtures/secAppleFundamentalFixtures.js'
import { RESEARCH_OBSERVATION_ACCOUNT, RESEARCH_OBSERVATION_DOMAIN, RESEARCH_OBSERVATION_VERSION,
  RESEARCH_OBSERVATION_BOUNDARIES, RESEARCH_EVIDENCE_ONLY } from '../lib/intelligence/researchObservationContract.js'

const databaseUrl = process.env.ATLAS_RESEARCH_TEST_DATABASE_URL
const NOW = '2026-12-20T12:00:00.000Z'
const NEXT = '2026-12-21T12:00:00.000Z'
const scoped = { organizationId: 'test-research-' + randomUUID(), teamWorkspaceId: 'team-a', userId: 'research-user',
  accountId: RESEARCH_OBSERVATION_ACCOUNT, decisionDomain: RESEARCH_OBSERVATION_DOMAIN }
const source = { ...scoped, version: RESEARCH_OBSERVATION_VERSION, eligibility: 'RESEARCH_QUALIFIED',
  symbol: 'AAPL', observedAt: NOW, research: { symbol: 'AAPL', stage: 'RESEARCH_QUALIFIED', expiresAt: '2026-12-20T18:00:00Z' },
  sources: { price: null }, boundaries: RESEARCH_OBSERVATION_BOUNDARIES }
// Keep the execution explicitly opt-in and reject every non-dedicated database.
describe.skipIf(!databaseUrl)('research observations on the existing PostgreSQL schema', () => {
  let pool
  let records
  let database
  beforeAll(async () => {
    const url = new URL(databaseUrl)
    if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.port !== '26924'
      || url.username !== 'atlas_research_test' || url.pathname !== '/atlas_research_test') throw new Error('Dedicated loopback research test database required.')
    pool = new pg.Pool({ connectionString: databaseUrl })
    const statements = MIGRATIONS.flatMap(migration => migration.statements).filter(sql =>
      /(?:CREATE TABLE IF NOT EXISTS|ALTER TABLE|ON) atlas_operator_actions\b/.test(sql))
    for (const sql of statements) await pool.query(sql)
    database = { connected:true,query:(...params)=>pool.query(...params), async transaction(fn) {
      const client=await pool.connect()
      try {await client.query('BEGIN');const result=await fn(client);await client.query('COMMIT');return result}
      catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
    } }
    records = createLongTermRecommendationRepository({ database })
  })
  afterAll(async () => { await pool?.end() })

  it('atomically preserves the first baseline and daily observation, scopes reads, and rejects cross-tenant appends', async () => {
    const params = { scope: scoped, reviewedByUserId: scoped.userId, reviewedAt: NOW, reviewConfirmed: true }
    const [a, b] = await Promise.all([records.saveResearchBaseline({ ...params, evidence: source }),
      records.saveResearchBaseline({ ...params, evidence: { ...source, sources: { price: { value: 999 } } } })])
    expect(a.record.id).toBe(b.record.id)
    expect([a.idempotent, b.idempotent].sort()).toEqual([false, true])
    const baseline = a.record
    const sample = { status: RESEARCH_EVIDENCE_ONLY, classification: RESEARCH_EVIDENCE_ONLY, observedAt: NEXT, symbol: 'AAPL',
      researchOnly: true, research: { stage: 'SCREENED' }, boundaries: RESEARCH_OBSERVATION_BOUNDARIES }
    for (const other of [{ ...scoped, organizationId: 'other-org' }, { ...scoped, teamWorkspaceId: 'other-team' }, { ...scoped, userId: 'other-user' }]) {
      expect(await records.listHistory({ scope: other, symbol: 'AAPL' })).toEqual([])
      expect(await records.listResearchBaselines({ scope: other })).toEqual([])
      expect(await records.findReviewed({ scope: other, recordId: baseline.id, symbol: 'AAPL' })).toBeNull()
      expect(await records.saveObservation({ scope: other, recommendationRecord: baseline, observation: sample })).toBeNull()
    }
    expect(await records.saveObservation({ scope: scoped, recommendationRecord: baseline, observation: { ...sample, observedAt: NOW } })).toBeNull()
    const [one, duplicate] = await Promise.all([records.saveObservation({ scope: scoped, recommendationRecord: baseline, observation: sample }),
      records.saveObservation({ scope: scoped, recommendationRecord: baseline, observation: { ...sample, research: { stage: 'RESEARCH_QUALIFIED' } } })])
    expect(one.record.id).toBe(duplicate.record.id)
    expect([one.idempotent, duplicate.idempotent].sort()).toEqual([false, true])
    const reopened = createLongTermRecommendationRepository({ database: { connected: true, query: (...params) => pool.query(...params) } })
    expect(await reopened.listHistory({ scope: scoped, symbol: 'AAPL' })).toEqual([baseline])
    expect(await reopened.listResearchBaselines({ scope: scoped })).toEqual([baseline])
    expect(await reopened.listObservations({ scope: scoped, recordId: baseline.id, symbol: 'AAPL' })).toEqual([one.record])
    const financialScope = { ...scoped, accountId: 'fidelity-roth-ira', decisionDomain: 'LONG_TERM_INVESTMENT' }
    expect(await reopened.listHistory({ scope: financialScope, symbol: 'AAPL' })).toEqual([])
    expect(await reopened.listObservations({ scope: financialScope, recordId: baseline.id, symbol: 'AAPL' })).toEqual([])
    const actionId = 'existing-paper-action-' + randomUUID()
    await pool.query('INSERT INTO atlas_operator_actions (id, payload, organization_id, team_workspace_id, user_id, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$6)',
      [actionId, { accountId: 'paper-portfolio' }, scoped.organizationId, scoped.teamWorkspaceId, scoped.userId, '2026-12-19T12:00:00Z'])
    const operatorActions = createPostgresRepository({ database: { connected: true, query: (...params) => pool.query(...params) } }).getStore('operatorActions')
    expect((await operatorActions.listScoped({ ...scoped, limit: 1 })).map(row => row.id)).toEqual([actionId])
    expect(await operatorActions.getScoped(baseline.id, scoped)).toBeNull()
    expect(await operatorActions.get(baseline.id)).toBeNull()
  })

  it('enforces the comparative deadline at insert and preserves first-writer uniqueness', async () => {
    const tenant = { ...scoped, organizationId: 'test-comparative-' + randomUUID() }
    const databaseNow = new Date((await pool.query('SELECT clock_timestamp() AS now')).rows[0].now).getTime()
    const iso = offset => new Date(databaseNow + offset).toISOString()
    const price = (symbol, asOf) => ({ symbol, asOf, value: 100, source: 'fixture-provider', dataStatus: 'LIVE', currency: 'USD', mic: symbol === 'VTI' ? 'ARCX' : 'XNAS' })
    const comparative = (observedAt, quoteAt) => ({ ...source, observedAt, requireAlignedBenchmark: true,
      research: { ...source.research, expiresAt: iso(600_000) }, sources: { price: price('AAPL', quoteAt) },
      benchmark: { status: 'CAPTURED_AT_SAVE_REVIEW', mark: price('VTI', quoteAt) } })
    const save = (evidence, scope = tenant) => records.saveResearchBaseline({ evidence, scope, reviewedByUserId: scope.userId,
      reviewedAt: evidence.observedAt, reviewConfirmed: true })
    // Both prices were valid at application capture but have expired at actual persistence.
    expect(await save(comparative(iso(-100_000), iso(-100_000)))).toEqual({ code: 'research_comparative_quotes_required' })
    expect(await records.listHistory({ scope: tenant, symbol: 'AAPL' })).toEqual([])
    const current = comparative(iso(-1000), iso(-2000))
    const [a, b] = await Promise.all([save(current), save(current)])
    expect(a.record.id).toBe(b.record.id)
    expect([a.idempotent, b.idempotent].sort()).toEqual([false, true])
    expect(a.record.payload.evidence).toMatchObject({ requireAlignedBenchmark: true, sources: current.sources, benchmark: current.benchmark })
    expect(await records.listHistory({ scope: { ...tenant, userId: 'other' }, symbol: 'AAPL' })).toEqual([])
    const standaloneTenant = { ...tenant, organizationId: 'test-standalone-' + randomUUID() }
    const standalone = { ...current, requireAlignedBenchmark: false, benchmark: { status: 'UNAVAILABLE' } }
    const first = await save(standalone, standaloneTenant)
    expect(await save(current, standaloneTenant)).toEqual({ code: 'research_comparative_baseline_conflict' })
    expect(await records.listHistory({ scope: standaloneTenant, symbol: 'AAPL' })).toEqual([first.record])
  })

  it('integrates synthetic discovery, valuation, human thesis/account review, atomic recommendation Save Review and forward benchmark reload', async () => {
    const tenant={...scoped,organizationId:'test-investment-flow-'+randomUUID(),accountId:'fidelity-roth-ira',decisionDomain:'LONG_TERM_INVESTMENT'}
    const clock=()=>COMPARISON_FIXTURE_NOW
    const acquisition=acquisitionFixture('AAPL')
    const fundamentalService=createFundamentalEvidenceService({secClient:{readIssuer:async()=>acquisition},clock})
    const screen=await createBroadMarketScreen({fundamentalService,clock})(0,1)
    expect(screen.candidates[0]).toMatchObject({symbol:'AAPL',stage:'RESEARCH_QUALIFIED',valuationStatus:'VALUATION_QUALIFIED'})
    const identity=getFundamentalResearchIdentity('AAPL')
    const fundamentalEvidence=buildFundamentalEvidencePacket({symbol:'AAPL',identity,acquisition,generatedAt:COMPARISON_FIXTURE_NOW})
    const filing=fundamentalEvidence.filings.latest10K
    const filingDocumentEvidence=buildFilingDocumentEvidence({identity,filing,documentResult:{ok:true,sourceUrl:filing.sourceUrl,text:appleAnnualFilingHtmlFixture(),retrievedAt:COMPARISON_FIXTURE_NOW}})
    const assumptions=getValuationAssumptions('AAPL')
    const intrinsic=buildValuationAnalysis({packet:fundamentalEvidence,assumptions})
    const at=new Date((await pool.query('SELECT clock_timestamp() AS now')).rows[0].now).toISOString()
    const accountContext=normalizeOwnerPortfolioInput({decisionDomain:'LONG_TERM_INVESTMENT',asOfDate:at.slice(0,10),cashUsd:225,totalContributionsUsd:225,holdings:[],fractionalPlanningSymbols:['AAPL']},{now:at}).data
    const account=await createInvestmentAccountContextRepository({database}).saveSnapshot({scope:tenant,snapshot:accountContext,reviewedByUserId:tenant.userId,reviewedAt:at,reviewConfirmed:true})
    expect(account.ok).toBe(true)
    const price=intrinsic.intrinsicValueRange.base*.7
    const priceAt=timestamp=>({symbol:'AAPL',price,priceBasis:AS_TRADED,instrumentIdentity:{mic:'XNAS',currency:'USD'},provenance:{dataStatus:'LIVE',provider:'fixture-provider',asOf:timestamp,fallbackUsed:false}})
    const valuation=buildValuationAnalysis({packet:fundamentalEvidence,assumptions,priceEvidence:priceAt(at),now:at})
    const thesis=buildStructuredInvestmentThesis({packet:fundamentalEvidence,valuation,filingEvidence:filingDocumentEvidence})
    const reviewed=await createInvestmentThesisRepository({database}).saveReviewedVersion({scope:tenant,thesis,reviewedByUserId:tenant.userId,reviewedAt:at,reviewConfirmed:true})
    expect(reviewed.ok).toBe(true)
    const thesisReview={reviewFingerprint:reviewed.version.payload.thesis.reviewFingerprint,reviewedAt:at}
    const benchmarkAt=timestamp=>({symbol:'VTI',value:200,asOf:timestamp,priceBasis:AS_TRADED,source:'fixture-provider',mic:'ARCX',currency:'USD',dataStatus:'LIVE'})
    function prepared(timestamp,markAt=timestamp) {
      const priceEvidence=priceAt(markAt)
      const intelligence=buildLongTermDecisionIntelligence({fundamentalEvidence,filingDocumentEvidence,valuation,thesis,thesisReview,priceEvidence,accountContext,actionPolicy:LONG_TERM_ACTION_POLICY,generatedAt:timestamp})
      expect(intelligence).toMatchObject({recommendation:'BUY',recommendationEligibility:'ELIGIBLE_FOR_HUMAN_REVIEW',boundaries:{liveBrokerExecution:'NEVER'}})
      expect(intelligence.sizing.proposedAmountUsd).toBeGreaterThan(0)
      expect(intelligence.sizing.proposedAmountUsd).toBeLessThanOrEqual(50)
      return {...buildLongTermRecommendationEvidence({composed:{intelligence,fundamentalEvidence,filingDocumentEvidence,thesisReview,generatedAt:timestamp},accountRecord:account.record}),benchmark:{status:'CAPTURED_AT_SAVE_REVIEW',mark:benchmarkAt(markAt)}}
    }
    const save=(evidence,scope=tenant)=>records.saveReviewed({evidence,scope,reviewedAt:evidence.observedAt,reviewConfirmed:true,reviewedByUserId:scope.userId,expectedReviewFingerprint:evidence.reviewFingerprint})
    const original=prepared(at)
    expect(await records.saveReviewed({evidence:original,scope:tenant,reviewedAt:at,reviewConfirmed:false,reviewedByUserId:tenant.userId,expectedReviewFingerprint:original.reviewFingerprint})).toMatchObject({ok:false,code:'human_save_review_required'})
    const [first,second]=await Promise.all([save(original),save(original)])
    expect(first.ok&&second.ok).toBe(true)
    expect(first.record.id).toBe(second.record.id)
    expect([first.idempotent,second.idempotent].sort()).toEqual([false,true])
    const reopened=createLongTermRecommendationRepository({database})
    expect(await reopened.listHistory({scope:tenant,symbol:'AAPL'})).toEqual([first.record])
    expect(await reopened.listHistory({scope:{...tenant,userId:'other-owner'},symbol:'AAPL'})).toEqual([])
    const expiredScope={...tenant,organizationId:'test-expired-flow-'+randomUUID()}
    const expiredAt=new Date(Date.parse(at)-100_000).toISOString()
    expect(await save(prepared(expiredAt),expiredScope)).toEqual({ok:false,code:'long_term_recommendation_review_stale'})
    expect(await reopened.listHistory({scope:expiredScope,symbol:'AAPL'})).toEqual([])
    // Force an in-flight unique-key wait to cross the quote deadline. The
    // insertion must roll back even if its initial SQL condition passed.
    const lockScope={...tenant,organizationId:'test-locked-flow-'+randomUUID()}
    const lockNow=new Date((await pool.query('SELECT clock_timestamp() AS now')).rows[0].now).getTime()
    const deadline=lockNow+2000
    const locked=prepared(new Date(lockNow).toISOString(),new Date(deadline-90_000).toISOString())
    const normalized={organizationId:lockScope.organizationId,teamWorkspaceId:lockScope.teamWorkspaceId,userId:lockScope.userId,accountId:lockScope.accountId,decisionDomain:lockScope.decisionDomain}
    const lockedId='long-term-recommendation-'+createHash('sha256').update(JSON.stringify({tenant:normalized,reviewFingerprint:locked.reviewFingerprint})).digest('hex').slice(0,32)
    const blocker=await pool.connect()
    let attempted
    try {
      await blocker.query('BEGIN')
      await blocker.query('INSERT INTO atlas_operator_actions(id,payload,organization_id,team_workspace_id,user_id) VALUES($1,$2,$3,$4,$5)',[lockedId,{fixture:true},lockScope.organizationId,lockScope.teamWorkspaceId,lockScope.userId])
      attempted=save(locked,lockScope)
      let waiting=false
      for(let i=0;i<25 && !waiting;i++){
        waiting=(await pool.query("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'INSERT INTO atlas_operator_actions%') AS waiting")).rows[0].waiting
        if(!waiting)await new Promise(resolve=>setTimeout(resolve,25))
      }
      expect(waiting).toBe(true)
      await new Promise(resolve=>setTimeout(resolve,Math.max(1,deadline-Date.now()+100)))
    } finally {await blocker.query('ROLLBACK');blocker.release()}
    expect(await attempted).toEqual({ok:false,code:'long_term_recommendation_review_stale'})
    expect(await reopened.listHistory({scope:lockScope,symbol:'AAPL'})).toEqual([])
    // Hypothetical elapsed observations in isolated persistence only.
    const later=new Date(Date.parse(at)+8*86400000).toISOString()
    const marks = buildLongTermForwardObservation({ evidence: original,
      targetMark: { symbol: 'AAPL', value: price * 1.1, asOf: later, priceBasis: AS_TRADED, source: 'fixture-provider', mic: 'XNAS', currency: 'USD', dataStatus: 'LIVE' },
      benchmarkMark: { ...benchmarkAt(later), value: 210 }, observedAt: later })
    expect(marks).toMatchObject({ status: 'COMPARISON_AVAILABLE', targetReturnPercent: null, relativeReturnPoints: null })
    const ledger = (initial, terminal) => ({
      symbol: terminal.symbol, mic: terminal.mic, currency: terminal.currency, quoteSource: terminal.source,
      coveredFrom: initial.asOf, coveredThrough: terminal.asOf, retrievedAt: later,
      version: CORPORATE_ACTION_EVIDENCE_VERSION, source: 'synthetic fixture', sourceUrl: 'https://issuer.test/actions',
      reference: 'verified no events in fixture interval', quoteBasis: 'UNADJUSTED_PRICE',
      coverage: { shareBasis: 'COMPLETE', cashDistributions: 'COMPLETE' }, events: [],
    })
    const performance = evaluateLongTermTotalReturn({ evidence: original, observation: marks,
      targetLedger: ledger(original.sources.price, marks.marks.target), benchmarkLedger: ledger(original.benchmark.mark, marks.marks.benchmark) })
    const observation = applyComparableForwardPerformance(original, marks, performance)
    expect(await reopened.saveObservation({scope:{...tenant,userId:'other-owner'},recommendationRecord:first.record,observation})).toBeNull()
    const saved=await reopened.saveObservation({scope:tenant,recommendationRecord:first.record,observation})
    expect(saved.idempotent).toBe(false)
    expect((await reopened.saveObservation({scope:tenant,recommendationRecord:first.record,observation})).idempotent).toBe(true)
    const forward=await reopened.listObservations({scope:tenant,recordId:first.record.id,symbol:'AAPL'})
    const summary=summarizeLongTermForwardPrices(first.record,forward)
    expect(summary.latest.targetReturnPercent).toBeCloseTo(10)
    expect(summary.latest.benchmarkReturnPercent).toBeCloseTo(5)
    expect(summary.latest.relativeReturnPoints).toBeCloseTo(5)
    expect(summary.samples[0].performance.target.evidence).toMatchObject({ version: CORPORATE_ACTION_EVIDENCE_VERSION,
      coverage: { shareBasis: 'COMPLETE', cashDistributions: 'COMPLETE' } })
    expect(summary.cashInclusive.relativeReturnPoints).toBeCloseTo(5)
    expect((await reopened.findReviewed({scope:tenant,recordId:first.record.id,symbol:'AAPL'})).payload.evidence).toEqual(first.record.payload.evidence)
  })
})
