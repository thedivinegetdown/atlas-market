import { describe, expect, it, vi } from 'vitest'
import cyclical from './fixtures/secCyclicalValuationFixture.json' with { type: 'json' }
import alphabet from './fixtures/secAlphabetValuationFixture.json' with { type: 'json' }
import { buildInvestmentResearchAdvisory } from '../lib/ai/investmentResearchAdvisory.js'
import { appleAnnualFilingHtmlFixture } from './fixtures/secAppleFundamentalFixtures.js'
import { createFundamentalEvidenceService } from '../lib/research/fundamentalEvidenceService.js'

const NOW = '2026-12-22T03:00:00.000Z'
const TENANT = {organizationId:'test-local-advisory-org',userId:'test-local-advisory-owner'}
const data = {...cyclical,GOOGL:alphabet}
function source(symbol, acquisition = data[symbol], clock = () => symbol==='GOOGL'?'2026-12-20T17:00:00.000Z':NOW) {
  const secClient = {readIssuer:vi.fn(async()=>structuredClone(acquisition))}
  return {service:createFundamentalEvidenceService({secClient,clock}),secClient}
}

function selection(prompt, highlights) {
  return {contract:'atlas-investment-research-advisory-v2',highlights,
    analysis:Object.fromEntries(Object.entries(prompt.outputSchema.properties.analysis.properties).map(([perspective,field])=>[perspective,field.enum[0]]))}
}
function fixtureRuntime(highlights) {
  const generateStructured = vi.fn(async ({prompt}) => {
    expect(JSON.stringify(prompt).length).toBeLessThanOrEqual(8000)
    expect(JSON.stringify(prompt)).not.toMatch(/test-local-advisory|accountId|holdings/)
    return selection(prompt,highlights)
  })
  return {enabled:true,authorizeRequest:vi.fn(async()=>({allowed:true})),
    provider:{provider:'explicit-offline-test-fixture',model:'selection-fixture',generateStructured}}
}

describe('reviewed broad-market investment advisory coverage',()=>{
  it.each([
    ['AMAT', {low:46.720817,base:98.178128,high:173.150275},'000162828026078645'],
    ['TXN', {low:7.130706,base:55.265733,high:108.831516},'000009747626000059'],
  ])('selects the same independently qualified %s valuation evidence and stress',async(symbol,range,accession)=>{
    const {service}=source(symbol)
    const runtime=fixtureRuntime(['valuation','valuation-stress'])
    const result=await buildInvestmentResearchAdvisory({symbol,focus:'valuation',tenantContext:TENANT,fundamentalService:service,runtime})
    expect(result).toMatchObject({status:'AVAILABLE',focus:'valuation',boundaries:{recommendationAuthority:false,governedTradingAuthority:false,liveBrokerExecution:'NEVER'},
      evidenceAsOf:[{symbol,evaluatedAt:NOW}]})
    const facts=result.highlights.flatMap(topic=>topic.sources)
    expect(facts.find(fact=>fact.id==='valuation')).toMatchObject({range,classification:'ANALYST_MODEL_ESTIMATE',sourceUrl:expect.stringContaining(accession)})
    expect(facts.find(fact=>fact.id==='terminal-dependency')).toMatchObject({classification:'ANALYST_MODEL_ESTIMATE',unit:'percent',value:expect.any(Number)})
    if(symbol==='TXN')expect(facts).toEqual(expect.arrayContaining([expect.objectContaining({id:'valuation-interim-source',sourceUrl:expect.stringContaining('000009747626000169')})]))
    expect(runtime.provider.generateStructured).toHaveBeenCalledOnce()
  })

  it('withholds Alphabet valuation instead of accepting previously rejected estimates',async()=>{
    const {service}=source('GOOGL')
    const runtime=fixtureRuntime(['valuation-evidence-gap'])
    const result=await buildInvestmentResearchAdvisory({symbol:'GOOGL',focus:'valuation',tenantContext:TENANT,fundamentalService:service,runtime})
    expect(result).toMatchObject({status:'AVAILABLE',missing:expect.arrayContaining(['valuation']),highlights:[expect.objectContaining({id:'valuation-evidence-gap'})]})
    const facts=result.highlights.flatMap(topic=>topic.sources)
    expect(facts.every(fact=>!fact.range)).toBe(true)
    expect(facts).toEqual(expect.arrayContaining([expect.objectContaining({id:'preferred-claim',value:18023000000,unit:'USD'}),expect.objectContaining({id:'outside-claim',value:6900000000,unit:'USD'})]))
    expect(runtime.provider.generateStructured).toHaveBeenCalledOnce()
  })

  it('compares two qualified semiconductor models within the unchanged prompt cap',async()=>{
    const secClient={readIssuer:vi.fn(async id=>structuredClone(data[id.symbol]))}
    const service=createFundamentalEvidenceService({secClient,clock:()=>NOW})
    const runtime=fixtureRuntime(['compare-valuation'])
    const result=await buildInvestmentResearchAdvisory({symbols:['AMAT','TXN'],focus:'comparison',tenantContext:TENANT,fundamentalService:service,runtime})
    expect(result).toMatchObject({status:'AVAILABLE',highlights:[{id:'compare-valuation',sources:expect.arrayContaining([
      expect.objectContaining({id:'AMAT:valuation',range:{low:46.720817,base:98.178128,high:173.150275,unit:'USD/share'}}),
      expect.objectContaining({id:'TXN:valuation',range:{low:7.130706,base:55.265733,high:108.831516,unit:'USD/share'}}),
    ])}]})
    expect(secClient.readIssuer).toHaveBeenCalledTimes(2)
  })

  it('rejects a topic omitted from a bounded comparison despite valid underlying source evidence', async()=>{
    const secClient={readIssuer:vi.fn(async id=>structuredClone(data[id.symbol])),
      readFilingDocument:vi.fn(async(_id,filing)=>({ok:true,sourceUrl:filing.sourceUrl,retrievedAt:NOW,text:appleAnnualFilingHtmlFixture()}))}
    const service=createFundamentalEvidenceService({secClient,clock:()=>NOW})
    const runtime=fixtureRuntime(['compare-valuation'])
    runtime.provider.generateStructured.mockImplementation(async({prompt})=>{
      const ids=prompt.outputSchema.properties.highlights.items.enum
      const omitted=['AMAT:purchase-eligibility','TXN:purchase-eligibility','AMAT:thesis-invalidation','TXN:thesis-invalidation',
        'AMAT:managementDiscussion','TXN:managementDiscussion','AMAT:valuation-stress','TXN:valuation-stress'].find(id=>!ids.includes(id))
      expect(omitted).toBeTruthy()
      return selection(prompt,['compare-valuation',omitted])
    })
    expect(await buildInvestmentResearchAdvisory({symbols:['AMAT','TXN'],focus:'comparison',tenantContext:TENANT,fundamentalService:service,runtime}))
      .toMatchObject({status:'DEGRADED',reason:'UNVALIDATED_MODEL_OUTPUT',highlights:[]})
    expect(runtime.provider.generateStructured).toHaveBeenCalledOnce()
  })

  it.each(['listing','sic','stale'])('rejects invalid %s evidence before model invocation',async(kind)=>{
    const acquisition=structuredClone(data.AMAT)
    if(kind==='listing')acquisition.submissions.data.exchanges=['NYSE']
    if(kind==='sic')acquisition.submissions.data.sic='6020'
    const {service}=source('AMAT',acquisition,()=>kind==='stale'?'2026-12-23T00:00:00.000Z':NOW)
    const runtime=fixtureRuntime(['valuation'])
    expect(await buildInvestmentResearchAdvisory({symbol:'AMAT',focus:'valuation',tenantContext:TENANT,fundamentalService:service,runtime}))
      .toMatchObject({status:'UNAVAILABLE',reason:'INSUFFICIENT_FRESH_EVIDENCE'})
    expect(runtime.provider.generateStructured).not.toHaveBeenCalled()
  })

  it('rejects unauthorized focus, unsupported symbols, unrelated selections and invented model facts',async()=>{
    const {service,secClient}=source('AMAT')
    const runtime=fixtureRuntime(['cash-conversion'])
    for(const request of [{symbol:'AMAT',focus:'BUY'},{symbol:'AMAT',focus:'comparison'},{symbol:'SPCX',focus:'valuation'}]){
      expect((await buildInvestmentResearchAdvisory({...request,tenantContext:TENANT,fundamentalService:service,runtime})).status).toBe('UNAVAILABLE')
    }
    expect(secClient.readIssuer).not.toHaveBeenCalled()
    expect(await buildInvestmentResearchAdvisory({symbol:'AMAT',focus:'valuation',tenantContext:TENANT,fundamentalService:service,runtime}))
      .toMatchObject({status:'DEGRADED',reason:'UNVALIDATED_MODEL_OUTPUT'})
    runtime.provider.generateStructured.mockImplementation(async ({prompt})=>({...selection(prompt,['valuation']),price:125}))
    expect(await buildInvestmentResearchAdvisory({symbol:'AMAT',focus:'valuation',tenantContext:TENANT,fundamentalService:service,runtime}))
      .toMatchObject({status:'DEGRADED',reason:'UNVALIDATED_MODEL_OUTPUT',highlights:[]})
  })
})
