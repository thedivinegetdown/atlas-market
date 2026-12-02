export function getLongTermQuoteDeadline(decision) {
  const { price, portfolioPricing, accountExpiresAt, researchExpiresAt } = decision ?? {}
  if (typeof price?.expiresAt !== 'string' || (portfolioPricing != null && typeof portfolioPricing.expiresAt !== 'string')) return null
  const positions = portfolioPricing?.positions ?? []
  if (!Array.isArray(positions) || positions.some((position) => typeof position?.expiresAt !== 'string')) return null
  const deadline = Math.min(Date.parse(price.expiresAt), portfolioPricing == null ? Infinity : Date.parse(portfolioPricing.expiresAt),
    accountExpiresAt == null ? Infinity : Date.parse(accountExpiresAt), researchExpiresAt == null ? Infinity : Date.parse(researchExpiresAt),
    ...positions.map((position) => Date.parse(position.expiresAt)))
  return Number.isFinite(deadline) ? deadline : null
}
