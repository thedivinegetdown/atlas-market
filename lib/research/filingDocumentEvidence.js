import { createHash } from 'node:crypto'
import { buildSecFilingDocumentUrl } from './secEdgarClient.js'

export const FILING_DOCUMENT_EVIDENCE_VERSION = 'filing-document-evidence-v1'

// SEC item titles on their own line (including titles split across lines).
// Requiring the actual title prevents inline Item 8 references from ending MD&A.
const managementTitle = "MANAGEMENT['’]?S\\s+DISCUSSION\\s+AND\\s+ANALYSIS(?:\\s+OF\\s+FINANCIAL\\s+CONDITION\\s+AND\\s+RESULTS\\s+OF\\s+OPERATIONS)?"
const marketRiskTitle = 'QUANTITATIVE\\s+AND\\s+QUALITATIVE\\s+DISCLOSURES\\s+ABOUT\\s+MARKET\\s+RISK'
function heading(item, title) {
  return `^[^\\S\\n]*ITEM[^\\S\\n]+${item}[. :_-]+[^\\S\\n]*(?:\\n[^\\S\\n]*)?${title}[^\\S\\n]*$`
}
const annualRisk = heading('1A', 'RISK\\s+FACTORS')
const annualManagement = heading('7', managementTitle)
const annualDefinitions = [
  { key: 'business', title: 'Business', start: heading('1', 'BUSINESS'), end: annualRisk },
  { key: 'riskFactors', title: 'Risk factors', start: annualRisk, end: [heading('1B', 'UNRESOLVED\\s+STAFF\\s+COMMENTS'), heading('1C', 'CYBERSECURITY'), heading('2', 'PROPERTIES')].join('|') },
  { key: 'managementDiscussion', title: 'Management discussion and analysis', start: annualManagement, end: [heading('7A', marketRiskTitle), heading('8', 'FINANCIAL\\s+STATEMENTS(?:\\s+AND\\s+SUPPLEMENTARY\\s+DATA)?')].join('|'), minimum: 200 },
]
const quarterlyManagement = heading('2', managementTitle)
const quarterlyDefinitions = [
  { key: 'financialStatements', title: 'Quarterly financial statements', start: heading('1', 'FINANCIAL\\s+STATEMENTS(?:\\s*\\(UNAUDITED\\))?'), end: quarterlyManagement },
  { key: 'managementDiscussion', title: 'Quarterly management discussion and analysis', start: quarterlyManagement, end: [heading('3', marketRiskTitle), heading('4', 'CONTROLS\\s+AND\\s+PROCEDURES')].join('|'), minimum: 200 },
  { key: 'riskFactors', title: 'Quarterly risk factors', start: annualRisk, end: [heading('2', 'UNREGISTERED\\s+SALES\\s+OF\\s+EQUITY\\s+SECURITIES(?:\\s+AND\\s+USE\\s+OF\\s+PROCEEDS)?'), heading('3', 'DEFAULTS\\s+UPON\\s+SENIOR\\s+SECURITIES'), heading('5', 'OTHER\\s+INFORMATION'), heading('6', 'EXHIBITS')].join('|') },
]
const MAX_SECTION_CHARACTERS = 20_000

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(deepFreeze)
    Object.freeze(value)
  }
  return value
}

function entityCodePoint(raw, radix) {
  const codePoint = Number.parseInt(raw, radix)
  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return ' '
  return String.fromCodePoint(codePoint)
}

function decodeEntities(value) {
  return value
    .replace(/&#(\d+);/g, (_match, code) => entityCodePoint(code, 10))
    .replace(/&#x([0-9a-f]+);/gi, (_match, code) => entityCodePoint(code, 16))
    .replaceAll('&nbsp;', ' ').replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"').replaceAll('&apos;', "'")
}

export function secHtmlToPlainText(html) {
  return decodeEntities(String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/(?:p|div|tr|li|h[1-6]|table|section)>/gi, '\n')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[\t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function sectionCandidates(text, definition) {
  const starts = [...text.matchAll(new RegExp(definition.start, 'gim'))]
  return starts.map((start, index) => {
    const contentStart = start.index + start[0].length
    const remaining = text.slice(contentStart)
    const next = new RegExp(definition.end, 'im').exec(remaining)
    const repeated = starts[index + 1]?.index - contentStart
    const bounded = Boolean(next) && !(repeated < next.index)
    const raw = remaining.slice(0, Math.min(next?.index ?? remaining.length, Number.isFinite(repeated) ? repeated : remaining.length)).trim()
    return { raw, bounded }
  }).filter((candidate) => candidate.raw.length > 0 && !/^\d+$/.test(candidate.raw))
}

function extractSection(text, definition, source) {
  const candidates = sectionCandidates(text, definition)
  const substantive = candidates.filter(candidate => candidate.raw.length >= (definition.minimum ?? 80))
  const selected = substantive[0] ?? candidates[0]
  if (!selected) return { section: null, issue: `missing_${definition.key}_section` }
  if (substantive.length > 1) return { section: null, issue: `ambiguous_${definition.key}_section` }
  const incomplete = !selected.bounded || !substantive.length
  const truncated = selected.raw.length > MAX_SECTION_CHARACTERS
  const sectionText = selected.raw.slice(0, MAX_SECTION_CHARACTERS)
  return { section: Object.freeze({ key: definition.key, title: definition.title, text: sectionText, characterCount: sectionText.length,
    sourceCharacterCount: selected.raw.length, truncated, coverage: incomplete ? 'INCOMPLETE' : truncated ? 'TRUNCATED' : 'COMPLETE',
    classification: 'UNTRUSTED_SEC_FILING_TEXT', evidence: source }), issue: incomplete ? `incomplete_${definition.key}_section` : null }
}

export function buildFilingDocumentEvidence({ identity, filing, documentResult, submissionEvidence } = {}) {
  const expectedUrl = buildSecFilingDocumentUrl(identity, filing, submissionEvidence, documentResult?.retrievedAt ?? submissionEvidence?.retrievedAt)
  const base = { version: FILING_DOCUMENT_EVIDENCE_VERSION, evidenceClass: 'FILING_DOCUMENT_RESEARCH_EVIDENCE', status: 'UNAVAILABLE',
    issuer: identity ? { symbol: identity.symbol ?? identity.tickers?.[0] ?? null, name: identity.issuer, cik: identity.cik } : null,
    filing: filing ? { accessionNumber: filing.accessionNumber, form: filing.form, filed: filing.filed, reportDate: filing.reportDate,
      primaryDocument: filing.primaryDocument, sourceUrl: expectedUrl } : null,
    retrievedAt: documentResult?.retrievedAt ?? null, sections: Object.freeze([]), issues: Object.freeze([]),
    boundaries: Object.freeze({ untrustedExternalContent: true, aiInstructionAuthority: false, recommendationAuthority: false,
      governedTradingAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER' }) }
  if (!expectedUrl) return deepFreeze({ ...base, issues: ['sec_filing_identity_invalid'] })
  if (!documentResult?.ok) return deepFreeze({ ...base, status: 'DEGRADED', issues: [documentResult?.code ?? 'sec_filing_unavailable'],
    ...(documentResult?.code === 'sec_rate_limited' && Number.isSafeInteger(documentResult.retryAfterSeconds) && documentResult.retryAfterSeconds > 0
      ? { retryAfterSeconds: documentResult.retryAfterSeconds } : {}) })
  if (documentResult.sourceUrl !== expectedUrl || !documentResult.retrievedAt || Number.isNaN(Date.parse(documentResult.retrievedAt))) {
    return deepFreeze({ ...base, status: 'DEGRADED', issues: ['sec_filing_provenance_mismatch'] })
  }
  const text = secHtmlToPlainText(documentResult.text)
  const source = Object.freeze({ accessionNumber: filing.accessionNumber, form: filing.form, filed: filing.filed,
    reportDate: filing.reportDate, sourceUrl: expectedUrl, retrievedAt: documentResult.retrievedAt })
  const definitions = /^10-Q(?:\/A)?$/.test(filing.form) ? quarterlyDefinitions : annualDefinitions
  const extracted = definitions.map(definition => extractSection(text, definition, source))
  const sections = extracted.flatMap(({ section }) => section ? [section] : [])
  const issues = extracted.flatMap(({ issue }) => issue ? [issue] : [])
  return deepFreeze({ ...base, status: issues.length === 0 ? 'AVAILABLE' : 'DEGRADED',
    documentSha256: createHash('sha256').update(String(documentResult.text)).digest('hex'), plainTextCharacterCount: text.length,
    sections, issues })
}
