import { COSTCO_OPERATING_STATEMENTS, KLA_OPERATING_STATEMENTS, matchesReviewedOperatingStatement } from './reviewedOperatingStatements.js'

// Filing-note observations used when Company Facts omits a balance-sheet line
// or reports a face amount alongside carrying-value components.
const DISCLOSURES = {
  COST: {
    ...COSTCO_OPERATING_STATEMENTS.current,
    cik: '0000909832',
    components: {
      shortTermBorrowings: {
        value: 0, section: 'Liquidity and Capital Resources — Bank Credit Facilities',
        basis: 'The filing states no short-term borrowings outstanding under its bank credit facilities at the quarter end. The reported debt balances still include current maturities of long-term debt.',
      },
    },
  },
  ADI: {
    cik: '0000006281', form: '10-K', accessionNumber: '0000006281-26-000089', reportDate: '2026-10-31', filed: '2026-11-24',
    sourceUrl: 'https://www.sec.gov/Archives/edgar/data/6281/000000628126000089/adi-20261031.htm',
    retrievedAt: '2026-12-27T00:14:25.355Z',
    documentSha256: '92da4e96a64886e9fead684f02c5f59fc39448bd2201d3d30c76f2b36b0f5b0b',
    shortTermPresentation: {
      grossMaturities: 1340212000, commercialPaper: 340379000, carryingMaturities: 1343021000,
      section: 'Consolidated Balance Sheet and debt principal / fair value table',
      basis: 'The short-term aggregate includes note maturities at face value plus commercial paper. Use only commercial paper in addition to the separately reported carrying amount of current note maturities.',
    },
  },
  KLAC: {
    ...KLA_OPERATING_STATEMENTS.current,
    cik: '0000319201',
    components: {
      currentLongTermDebt: {
        value: 0, section: 'Note 7 — Debt',
        basis: 'The entire senior-note carrying balance is classified as noncurrent in the debt note.',
      },
      noncurrentLongTermDebt: {
        value: 5723289000, section: 'Note 7 — Debt',
        basis: 'Senior-note principal less swap fair value, unamortized discount and issuance costs equals noncurrent debt.',
      },
      shortTermBorrowings: {
        value: 0, section: 'Condensed Consolidated Balance Sheets and Note 7 — Debt',
        basis: 'The borrowing schedule consists of noncurrent senior notes and the disclosed revolving line has no outstanding borrowings.',
      },
    },
  },
  NVDA: {
    cik: '0001045810',
    form: '10-Q',
    accessionNumber: '0001045810-26-000101',
    reportDate: '2026-10-25',
    filed: '2026-12-09',
    sourceUrl: 'https://www.sec.gov/Archives/edgar/data/1045810/000104581026000101/nvda-20261025.htm',
    retrievedAt: '2026-12-22T02:54:04.613Z',
    documentSha256: 'dc04c847b622f41e0f9e05cfc3ead9a4d6527e795d279e63bee31274b2611ca0',
    commitments: {
      grossGuaranteeExposure: {
        label: 'Maximum gross exposure under guarantees', value: 118e9, section: 'Commitments and Contingencies — Guarantees',
        basis: 'Maximum gross exposure before mitigation. Contingent support is not outstanding borrowing or the fair value of a liability.',
      },
      contingentCloudCommitments: {
        label: 'Maximum contingent cloud service commitments', value: 32e9, section: 'Commitments and Contingencies — Neocloud cloud service agreements',
        basis: 'Maximum if financing, deployment and acceptance conditions are met. Substantially all commitments were not yet effective.',
      },
    },
    components: {
      shortTermBorrowings: {
        value: 0,
        section: 'Condensed Consolidated Balance Sheets and Liquidity and Capital Resources',
        basis: 'The short-term debt line is nil. The liquidity discussion separately confirms no commercial paper outstanding.',
      },
    },
  },
  AMZN: {
    cik: '0001018724',
    form: '10-Q',
    accessionNumber: '0001018724-26-000040',
    reportDate: '2026-09-30',
    filed: '2026-10-30',
    sourceUrl: 'https://www.sec.gov/Archives/edgar/data/1018724/000101872426000040/amzn-20260930.htm',
    retrievedAt: '2026-12-22T02:57:34.527Z',
    documentSha256: 'f0146b4aea0298b003405acfe3ee4321e720b35d109259b87ccb696015366f6b',
    faceToCarrying: {
      faceValue: 180887e6,
      netDiscountAndIssuanceCosts: 935e6,
      section: 'Debt note — long-term debt table',
    },
  },
}

export function getReviewedBorrowingDisclosure(identity, filing, generatedAt) {
  const review = Object.hasOwn(DISCLOSURES, identity.symbol) ? DISCLOSURES[identity.symbol] : null
  return review && identity.cik === review.cik && matchesReviewedOperatingStatement(review, filing, generatedAt) ? review : null
}
