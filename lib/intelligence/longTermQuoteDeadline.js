export function getLongTermQuoteDeadline(decision) {
  const { price, portfolioPricing, accountExpiresAt, researchExpiresAt, issuerExposure } = decision ?? {}
  if (typeof price?.expiresAt !== 'string' || (portfolioPricing != null && typeof portfolioPricing.expiresAt !== 'string')) return null
  const positions = portfolioPricing?.positions ?? []
  if (!Array.isArray(positions) || positions.some((position) => typeof position?.expiresAt !== 'string')) return null
  const disclosureExpiries = issuerExposure?.limitPercent != null
    ? (issuerExposure.after ?? issuerExposure.before)?.disclosures.filter(disclosure => ['RECENT', 'AGING'].includes(disclosure.freshness))
      .map(disclosure => Date.parse(disclosure.expiresAt)) ?? []
    : []
  const deadline = Math.min(...disclosureExpiries, Date.parse(price.expiresAt), portfolioPricing == null ? Infinity : Date.parse(portfolioPricing.expiresAt),
    accountExpiresAt == null ? Infinity : Date.parse(accountExpiresAt), researchExpiresAt == null ? Infinity : Date.parse(researchExpiresAt),
    ...positions.map((position) => Date.parse(position.expiresAt)))
  return Number.isFinite(deadline) ? deadline : null
}
