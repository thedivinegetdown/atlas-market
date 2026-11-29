import { createHash } from 'node:crypto'
import { buildSecFilingDocumentUrl } from './secEdgarClient.js'

export const FILING_DOCUMENT_EVIDENCE_VERSION = 'filing-document-evidence-v1'

const SECTION_DEFINITIONS = Object.freeze([
  Object.freeze({ key: 'business', title: 'Business', start: '\\bITEM\\s+1[.\\s:\\-]+BUSINESS\\b', end: '\\bITEM\\s+1A[.\\s:\\-]+RISK\\s+FACTORS\\b' }),
  Object.freeze({ key: 'riskFactors', title: 'Risk factors', start: '\\bITEM\\s+1A[.\\s:\\-]+RISK\\s+FACTORS\\b', end: '\\bITEM\\s+(?:1B|2)[.\\s:\\-]+' }),
  Object.freeze({ key: 'managementDiscussion', title: 'Management discussion and analysis', start: "\\bITEM\\s+7[.\\s:\\-]+MANAGEMENT['’]?S\\s+DISCUSSION\\s+AND\\s+ANALYSIS", end: '\\bITEM\\s+(?:7A|8)[.\\s:\\-]+' }),
])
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
  const starts = [...text.matchAll(new RegExp(definition.start, 'gi'))]
  return starts.map((start) => {
    const contentStart = start.index + start[0].length
    const remaining = text.slice(contentStart)
    const next = new RegExp(definition.end, 'i').exec(remaining)
    const raw = remaining.slice(0, next?.index ?? remaining.length).trim()
    return { raw, offset: start.index }
  }).filter((candidate) => candidate.raw.length >= 80)
}

function extractSection(text, definition, source) {
  const selected = sectionCandidates(text, definition).sort((left, right) => right.raw.length - left.raw.length || right.offset - left.offset)[0]
  if (!selected) return null
  const truncated = selected.raw.length > MAX_SECTION_CHARACTERS
  const sectionText = selected.raw.slice(0, MAX_SECTION_CHARACTERS)
  return Object.freeze({ key: definition.key, title: definition.title, text: sectionText, characterCount: sectionText.length, truncated,
    classification: 'UNTRUSTED_SEC_FILING_TEXT', evidence: source })
}

export function buildFilingDocumentEvidence({ identity, filing, documentResult } = {}) {
  const expectedUrl = buildSecFilingDocumentUrl(identity, filing)
  const base = { version: FILING_DOCUMENT_EVIDENCE_VERSION, evidenceClass: 'FILING_DOCUMENT_RESEARCH_EVIDENCE', status: 'UNAVAILABLE',
    issuer: identity ? { symbol: identity.symbol ?? identity.tickers?.[0] ?? null, name: identity.issuer, cik: identity.cik } : null,
    filing: filing ? { accessionNumber: filing.accessionNumber, form: filing.form, filed: filing.filed, reportDate: filing.reportDate,
      primaryDocument: filing.primaryDocument, sourceUrl: expectedUrl } : null,
    retrievedAt: documentResult?.retrievedAt ?? null, sections: Object.freeze([]), issues: Object.freeze([]),
    boundaries: Object.freeze({ untrustedExternalContent: true, aiInstructionAuthority: false, recommendationAuthority: false,
      governedTradingAuthority: false, automaticExecution: false, liveBrokerExecution: 'NEVER' }) }
  if (!expectedUrl) return deepFreeze({ ...base, issues: ['sec_filing_identity_invalid'] })
  if (!documentResult?.ok) return deepFreeze({ ...base, status: 'DEGRADED', issues: [documentResult?.code ?? 'sec_filing_unavailable'] })
  if (documentResult.sourceUrl !== expectedUrl || !documentResult.retrievedAt || Number.isNaN(Date.parse(documentResult.retrievedAt))) {
    return deepFreeze({ ...base, status: 'DEGRADED', issues: ['sec_filing_provenance_mismatch'] })
  }
  const text = secHtmlToPlainText(documentResult.text)
  const source = Object.freeze({ accessionNumber: filing.accessionNumber, form: filing.form, filed: filing.filed,
    reportDate: filing.reportDate, sourceUrl: expectedUrl, retrievedAt: documentResult.retrievedAt })
  const sections = SECTION_DEFINITIONS.map((definition) => extractSection(text, definition, source)).filter(Boolean)
  const missing = SECTION_DEFINITIONS.filter((definition) => !sections.some((section) => section.key === definition.key))
    .map((definition) => `missing_${definition.key}_section`)
  return deepFreeze({ ...base, status: sections.length === SECTION_DEFINITIONS.length ? 'AVAILABLE' : 'DEGRADED',
    documentSha256: createHash('sha256').update(String(documentResult.text)).digest('hex'), plainTextCharacterCount: text.length,
    sections, issues: missing })
}
