# Investment Intelligence Development Progress

This file is a non-sensitive resumption record for the authorized Atlas Market investment-intelligence program. Production acceptance remains separate from local qualification.

## Authority and protected work

- Development worktree: `F:\atlas-market-investment-intelligence`
- Development branch: `codex/investment-intelligence-baseline-0e84514`
- Released parent: `0e84514a98c7396385d26c1932e6bd004d323d36`
- Fundamental Evidence V1 candidate: `701274b401b1a3bdd1360c19befb36805385e649`
- `origin/main` was still the released parent when checked on 2026-11-29.
- The protected `F:\atlas-market` checkout remained at `f1c5faa1593b8ed9c9d1051b5d8ba2b46a3be6f0` with 5 tracked and 65 untracked status entries.

## Phase 1 — Fundamental Evidence Packet V1

- Status: locally qualified and live-SEC reconciled; not production authenticated.
- AAPL identity, filings, period classification, units, provenance, debt aggregation and free-cash-flow derivation are implemented.
- Offline validation at candidate creation: 77 focused tests; 2,170 full-suite tests with one skip; CI, lint and production build passed.
- Live SEC verification on 2026-11-29: two HTTP 200 responses, identity valid, 19 normalized observations matched raw Company Facts, packet `AVAILABLE`, no issues.
- Release blocker: candidate `/research/AAPL` has not been accepted in an authenticated deployed or integrated local browser environment. Do not repeat SEC acquisition solely to reproduce accepted evidence.

## Phase 2 — Fundamental coverage

- In progress. Verified issuer-registry checkpoint: `9cff7409f08beb1002b1f16c04e3349aa68e4c21`.
- SEC `company_tickers_exchange.json` was acquired once on 2026-11-29 and used to bind requested public-company identities.
- Domestic 10-K/10-Q issuers are enabled only after deterministic registry validation.
- Foreign private issuers are identity-verified but remain unavailable until 20-F/6-K and taxonomy behavior is implemented and tested.
- SPCX remains research-only despite an SEC identity match; Atlas provider request/response binding remains unqualified.
- OTCM, VTI and QQQ were not present in that SEC exchange response and are not inferred into company-fundamental coverage. ETFs require a separate fund-evidence model.
- Balance-sheet and capital evidence checkpoint: `cd2dbc27b11c7fcac0cd781bbd46fcf005e21e0f`.
- Evidence includes assets, liabilities, shareholders' equity, common shares outstanding, weighted-average diluted shares and share repurchases.
- Deterministic annual operating margin, net margin, free-cash-flow margin and debt-to-equity calculations require aligned accession numbers and periods; zero or misaligned denominators fail closed.
- Annual filed-observation history and adjacent-period growth are in progress. Historical free cash flow is derived only from aligned operating-cash-flow and capital-expenditure filings; zero and sign-crossing denominators abstain.

## Non-negotiable boundaries

- `LIVE_BROKER_EXECUTION=NEVER`; manual Fidelity execution only.
- Fundamental and AI research have no governed trading or paper-decision authority.
- Preserve tenant/account isolation, human approval gates, 1% trade risk, 6% portfolio heat, candle-finality controls, EDGE.2 manual-only restrictions and PA.4 unqualified status.

## Next bounded actions

1. Qualify this registry checkpoint with focused and repository validation, then commit it.
2. Extend the packet with shares, assets, liabilities and equity plus aligned historical series and growth calculations for supported domestic issuers.
3. Implement a separate foreign-private-issuer normalization profile before enabling NU, SE, MNDY, CHKP, STVN, WIX, KARO or IGIC.
4. Build VTI/QQQ fund evidence separately; never run company DCF logic against ETFs.
