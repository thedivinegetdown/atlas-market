export const KLA_OPERATING_STATEMENTS = Object.freeze({
  annual: Object.freeze({
    form: '10-K', accessionNumber: '0000319201-26-000027', reportDate: '2026-06-30', filed: '2026-08-06',
    sourceUrl: 'https://www.sec.gov/Archives/edgar/data/319201/000031920126000027/klac-20260630.htm',
    retrievedAt: '2026-12-27T00:09:46.187Z', documentSha256: 'bac91daf3621bf6ca12f4585f44c1c2f4d42c9f7108ee54044c2aa0cbc69276e',
  }),
  current: Object.freeze({
    form: '10-Q', accessionNumber: '0000319201-26-000034', reportDate: '2026-09-30', filed: '2026-10-29',
    sourceUrl: 'https://www.sec.gov/Archives/edgar/data/319201/000031920126000034/klac-20260930.htm',
    retrievedAt: '2026-12-27T00:10:17.251Z', documentSha256: '0588eb82083434bdc4eb3d26f6178ceb6f75a55a0535e04cc375d688be1dc274',
  }),
})

export const COSTCO_OPERATING_STATEMENTS = Object.freeze({
  annual: Object.freeze({
    form: '10-K', accessionNumber: '0000909832-26-000093', reportDate: '2026-08-30', filed: '2026-10-07',
    sourceUrl: 'https://www.sec.gov/Archives/edgar/data/909832/000090983226000093/cost-20260830.htm',
    retrievedAt: '2026-12-27T00:23:12.611Z', documentSha256: '82da603ca093a14fc062fdbedc82df6255beae770c8e082e263a176ee40171e2',
  }),
  current: Object.freeze({
    form: '10-Q', accessionNumber: '0000909832-26-000185', reportDate: '2026-11-22', filed: '2026-12-16',
    sourceUrl: 'https://www.sec.gov/Archives/edgar/data/909832/000090983226000185/cost-20261122.htm',
    retrievedAt: '2026-12-27T00:23:43.474Z', documentSha256: '370048d22d95f76666c9b766c3d56c6371ab44d832866706d6de19bcd5aee739',
  }),
})

const REVIEWED = {
  KLAC: { cik: '0000319201', ...KLA_OPERATING_STATEMENTS },
  COST: { cik: '0000909832', ...COSTCO_OPERATING_STATEMENTS, pretaxFromNetPlusTax: true },
}

const WALMART_REVENUE_SCOPE = {
  annual: {
    form: '10-K', accessionNumber: '0000104169-26-000055', reportDate: '2026-01-31', filed: '2026-03-13',
    sourceUrl: 'https://www.sec.gov/Archives/edgar/data/104169/000010416926000055/wmt-20260131.htm',
    retrievedAt: '2026-12-27T00:24:14.763Z', documentSha256: '8f3ef79c4ef859e40d91b264403925c2fd70758a440188c29deda3c1f2d4f6ab',
    other: { '2025-02-01:2026-01-31': 6750e6, '2024-02-01:2025-01-31': 6447e6, '2023-02-01:2024-01-31': 5488e6 },
  },
  current: {
    form: '10-Q', accessionNumber: '0000104169-26-000174', reportDate: '2026-10-31', filed: '2026-11-30',
    sourceUrl: 'https://www.sec.gov/Archives/edgar/data/104169/000010416926000174/wmt-20261031.htm',
    retrievedAt: '2026-12-27T00:24:45.985Z', documentSha256: '470abf3ef88c7fa92883888ced1416c95c9068ab056cb1e6f8900a4eb6a412a0',
    other: { '2026-02-01:2026-10-31': 5982e6, '2026-08-01:2026-10-31': 2078e6,
      '2025-02-01:2025-10-31': 5007e6, '2025-08-01:2025-10-31': 1727e6 },
  },
}

export function matchesReviewedOperatingStatement(review, filing, generatedAt) {
  return Boolean(filing && Date.parse(review.retrievedAt) <= Date.parse(generatedAt)
    && ['form', 'accessionNumber', 'reportDate', 'filed', 'sourceUrl'].every(key => review[key] === filing[key]))
}

export function getReviewedOperatingStatements(identity, targets, generatedAt) {
  const review = Object.hasOwn(REVIEWED, identity.symbol) ? REVIEWED[identity.symbol] : null
  return review && identity.cik === review.cik && targets && matchesReviewedOperatingStatement(review.annual, targets.annual, generatedAt)
    && matchesReviewedOperatingStatement(review.current, targets.instant, generatedAt) ? review : null
}

export function getReviewedRevenueScope(identity, targets, generatedAt) {
  const { annual, current } = WALMART_REVENUE_SCOPE
  return identity.symbol === 'WMT' && identity.cik === '0000104169' && targets
    && matchesReviewedOperatingStatement(annual, targets.annual, generatedAt)
    && matchesReviewedOperatingStatement(current, targets.instant, generatedAt) ? WALMART_REVENUE_SCOPE : null
}
