export function getLongTermQuoteDeadline(decision) {
  const { price, portfolioPricing } = decision ?? {}
  if (typeof price?.expiresAt !== 'string' || (portfolioPricing != null && typeof portfolioPricing.expiresAt !== 'string')) return null
  const deadline = Math.min(Date.parse(price.expiresAt), portfolioPricing == null ? Infinity : Date.parse(portfolioPricing.expiresAt))
  return Number.isFinite(deadline) ? deadline : null
}
