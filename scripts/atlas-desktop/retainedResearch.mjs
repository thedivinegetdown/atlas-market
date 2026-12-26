import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFundamentalEvidenceService } from '../../lib/research/fundamentalEvidenceService.js'
import { getFundamentalResearchIdentity } from '../../lib/research/fundamentalIssuerRegistry.js'
import { buildFilingDocumentEvidence } from '../../lib/research/filingDocumentEvidence.js'
import { broadMarketSnapshotAt } from '../../lib/research/broadMarketUniverse.js'
import { buildInvestmentOpportunityBriefing } from '../../lib/discovery/investmentOpportunityBriefing.js'

export async function openRetainedResearch(root) {
  const local = join(root,'.netlify')
  const retained = join(local,'valuation-expansion-evidence')
  const json = async path=>JSON.parse(await readFile(path,'utf8'))
  const apple = await json(join(local,'local-aapl-filing-thesis-acceptance.json'))
  const board = await json(join(retained,'screen-replay.json'))
  const data = Object.fromEntries(await Promise.all(['AMAT','TXN','GOOGL'].map(async symbol=>[symbol,await json(join(retained,symbol+'.json'))])))
  const document = buildFilingDocumentEvidence({
    identity:getFundamentalResearchIdentity('AAPL'),filing:apple.packet.filings.latest10K,
    documentResult:{ok:true,sourceUrl:apple.filing.filing.sourceUrl,retrievedAt:apple.filing.retrievedAt,
      text:await readFile(join(local,'local-aapl-filing-thesis-source.html'),'utf8')},
  })
  if(document.documentSha256!==apple.filing.documentSha256) throw Error('Retained Apple filing integrity check failed.')
  const broad = createFundamentalEvidenceService({clock:()=>board.now,secClient:{
    async readIssuer(identity) {
      if(!data[identity.symbol]) throw Error('Retained issuer unavailable')
      return data[identity.symbol].acquisition
    },
    async readFilingDocument(identity,filing) {
      const evidence=data[identity.symbol]?.documents[filing.form]
      if(!evidence?.ok||evidence.filing.accessionNumber!==filing.accessionNumber) throw Error('Retained filing unavailable')
      return evidence
    },
  }})
  const candidates=['AMAT','TXN','GOOGL'].map(symbol=>board.results[symbol].candidate)
  const comparison=buildInvestmentOpportunityBriefing({now:Date.parse(board.now),results:{top100:{
    universe:'top100',generatedAt:board.now,snapshot:broadMarketSnapshotAt(board.now),candidates,
    boundaries:{researchOnly:true,recommendationAuthority:false,governedTradingAuthority:false,liveBrokerExecution:'NEVER'},
  }}}).comparison
  return { comparison, fundamentalService:{
    readInvestmentAdvisoryEvidence(symbol) {
      return symbol==='AAPL'?{fundamentalEvidence:apple.packet,filingDocumentEvidence:document}:broad.readInvestmentAdvisoryEvidence(symbol)
    },
  }}
}
