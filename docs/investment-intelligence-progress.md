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
- Annual filed-observation history and growth checkpoint: `f316cd050d59b4a45f9db8a1f9419c09dbbecc4f`.
- Historical free cash flow is derived only from aligned operating-cash-flow and capital-expenditure filings; zero and sign-crossing denominators abstain.

## Phase 3 — Valuation intelligence

- AAPL valuation checkpoint: `e8ebacb8cb4d2e32f122358cc38938dd87e9847a`; no recommendation authority is introduced.
- Deterministic bear/base/bull equity valuation uses disclosed equity-FCF DCF, diluted-EPS multiple and FCF-per-share multiple methods.
- The DCF treats operating cash flow minus capital expenditure as an equity-FCF approximation and therefore does not subtract debt again.
- All growth, dilution, discount-rate, terminal-growth and multiple inputs are versioned analyst assumptions, never presented as market facts.
- Missing/degraded identity-bound evidence, non-positive FCF/EPS, invalid share counts or invalid terminal assumptions produce `INSUFFICIENT_EVIDENCE`.
- Price-relative upside and margin of safety require identified `LIVE` price provenance; intrinsic values remain research estimates.
- A 3×3 base-scenario DCF sensitivity grid varies explicit growth and discount rate and is explicitly not a probability distribution.
- Suitability metadata classifies the method as an equity-FCF approximation and records that cash/debt adjustments are not applied, preventing enterprise/equity-value confusion.
- Sensitivity/suitability checkpoint: `d6e96750f0dd50439df1a8c7dfe6179df8a741ac`.

## Phase 4 — Business quality and investment thesis

- Evidence-only thesis foundation checkpoint: `62d793771b195583a46bb9a9e7337e08fc57eeb9`.
- The draft is integrated into existing Symbol Research with responsive SEC-linked facts, classified interpretations/risks, invalidation criteria and explicit missing research.
- Verified financial facts carry SEC accession, filing, period, taxonomy, concept, unit and source references.
- Deterministic valuation interpretations, Owner planning assumptions and research gaps are separately classified.
- The draft records risks and machine-checkable invalidation criteria, but does not invent business-model, moat, management, regulatory or catalyst claims before filing-text evidence exists.
- Integrated thesis presentation checkpoint: `04811faeba466e04b97edc64900e14ba9f994921`.
- An immutable repository boundary is in progress using the existing tenant-scoped `atlas_operator_actions` infrastructure: physical organization/team/user scope, payload account/domain/symbol scope, content-addressed idempotency and insert-only conflict behavior.
- Immutable repository checkpoint: `ec5643e6ebd1eaac262a6df79b6bde0a2643855a`.
- An authenticated GET/POST API now lists scoped history and saves only a server-regenerated draft after Owner confirmation, CSRF validation and an exact evidence-review fingerprint match.
- Client-supplied thesis content is ignored. The review fingerprint is stable across unchanged SEC retrieval timestamps but changes with filing, financial-input, engine or assumption revisions.
- Reviewed-version API checkpoint: `2b26d2a0cb3845cd7bd6acd335ed00cef5bc868d`.
- Existing Symbol Research now exposes an explicit two-step Human Save Review control, immutable current-symbol history and stale-review failure guidance. Loading Research never saves a thesis, and rapid duplicate confirmation is suppressed client-side in addition to server idempotency.
- The saved artifact remains a server-regenerated evidence snapshot, not a recommendation, approval or trading authorization. No database mutation was performed during automated development validation.
- Human Save Review focused validation: 17 tests passed across UI, engine, API, repository and client contracts. Full `ci:verify` passed configuration, API-control inventory, standalone tests, lint, production build and performance budget; lint reported 23 warnings against the 26-warning baseline.
- Human Save Review checkpoint: `d2c595cfc01059deeaeabe8086a92fd2718c6f80`.
- A filing-document evidence foundation now derives a fixed SEC Archives URL only from a cross-checked CIK, 10-K accession and safe primary-document filename. Callers cannot supply an external URL; rate limiting is not retried; existing timeout, response-size, pacing and process-local cache controls apply.
- The offline normalizer strips active HTML content, extracts bounded Business, Risk Factors and MD&A sections, records a document SHA-256 plus filing/retrieval provenance, and labels every section `UNTRUSTED_SEC_FILING_TEXT`. Missing sections and provenance mismatches degrade explicitly.
- Filing-evidence focused validation: 28 tests passed across the SEC client, document evidence, financial packet, API and thesis engine. Full `ci:verify` passed all stages with 23 lint warnings against the 26-warning baseline. No live SEC request was made for this checkpoint.
- Filing-evidence foundation checkpoint: `04106b2fb0ffacc70b9bbde12f5f598a1f400f0a`.
- The authenticated Fundamental Evidence endpoint now uses one combined service operation: submissions and Company Facts are acquired once, followed by the selected annual filing only when SEC has not rate-limited either JSON request. The warm function service retains the existing bounded cache.
- Existing Symbol Research includes a Business Quality Evidence panel with escaped bounded excerpts, SEC filing links, retrieval/provenance state and explicit untrusted-content boundaries. The structured thesis accepts only exact current-issuer/current-accession Business, Risk Factors and MD&A evidence; the document hash participates in Human Save Review staleness detection.
- Owner-facing filing integration focused validation: 38 tests passed; the wider Research/mobile integration set passed 58 tests. Full `ci:verify` passed all stages with 23 lint warnings against the 26-warning baseline. Evidence is offline-fixture/local-build qualified only: no live filing-document acquisition, authenticated browser acceptance or production verification occurred.

## Phase 5 — Separate investment workflows

- In progress. A deterministic registry separates `LONG_TERM_INVESTMENT` / `fidelity-roth-ira` from `SWING_TRADE` / `fidelity-individual`.
- Approximate initial capital, contribution cadence and investment horizon are labeled `NOT_A_VERIFIED_ACCOUNT_BALANCE`; no paper balance or planning assumption is promoted into actual Owner portfolio data.
- Portfolio defaults to the long-term Roth IRA planning context. Existing Atlas `paper-portfolio` positions, performance and exits appear only inside the swing workflow with an explicit statement that they are not Fidelity holdings or cash.
- Both contexts preserve manual Owner execution and `LIVE_BROKER_EXECUTION=NEVER`; no brokerage connection, credentials, database mutation or financial operation is introduced.
- Workflow-focused validation: 19 tests passed across domain, UI, paper-exit and responsive workspace behavior. Full `ci:verify` passed every stage with 23 lint warnings against the 26-warning baseline.
- Separate workflow checkpoint: `63df9a77661aa6de64a1d9bc8fc0000c447318d5`.
- An authenticated `investment-account-contexts` GET/POST boundary now derives the account exclusively from the decision domain, validates bounded cash/contribution/holding snapshots, and saves immutable content-addressed snapshots in existing tenant/team/user-scoped operator storage.
- Writes require Owner/admin authority, CSRF and explicit Human Save Review. Values remain `OWNER_REPORTED_UNVERIFIED`; current market values, paper-ledger records and recommendation authority are excluded. No schema migration is required.
- Account-context focused validation: 36 tests passed across normalization, repository, API, client, CSRF and API-inventory controls. Full `ci:verify` passed every stage with 23 lint warnings against the 26-warning baseline. No database connection or mutation occurred during validation.
- Account-context API/repository checkpoint: `5459a428313627ef8a0069ebabd9620420a5cfaf`.
- Both separated Portfolio contexts now load only their own latest snapshot and expose an Owner-managed cash, cumulative-contribution and fractional-holdings form. The form validates locally but cannot write until the Owner opens a review dialog and confirms Save Review.
- Switching workflows clears/filter-protects the prior context; changes never auto-save. Latest values remain Owner-reported/unverified, current market values are excluded, and the UI reiterates that Fidelity is not connected.
- Owner-form focused validation: 16 tests passed across the form, workflows, API/client, repository and existing paper exit. Full `ci:verify` passed every stage with 23 lint warnings against the 26-warning baseline. Only fixtures/mocked persistence were used.
- Owner portfolio Save Review checkpoint: `c45bfd599aeeb08bae176095811be1f2c2e52b34`.

## Phase 6 — AI Investment Decision Intelligence

- In progress. Existing Decision Intelligence now exposes explicit `SWING_TRADE` and `LONG_TERM_INVESTMENT` domain projections without changing governed swing-plan composition, ranking, risk or paper-only behavior.
- The deterministic long-term foundation requires fresh identity-bound fundamentals, current cited annual filing evidence, suitable valuation, an exact matching immutable thesis review, identified `LIVE` price provenance, and a separated Owner-reported Roth IRA snapshot.
- Missing any input produces `INSUFFICIENT_EVIDENCE` with exact blockers. Complete fixture evidence produces policy-gated `WAIT`; BUY/ADD/HOLD/REDUCE/SELL and exact amount/share sizing remain withheld until a bounded action policy is separately implemented and qualified.
- AI cannot override eligibility, intrinsic value is labeled as a model estimate, and fundamental research cannot become governed trading evidence. Broker connectivity and live execution remain disabled.
- Long-term Decision Intelligence focused validation: 23 tests passed across the new evaluator and existing orchestrator/API/UI. Full `ci:verify` passed every stage with 23 lint warnings against the 26-warning baseline.
- Abstention-domain checkpoint: `b87d591aa3b41a65aa6d201a786a06e06c981fcf`.
- A GET-only, organization-authenticated long-term composition endpoint now accepts only the issuer symbol and regenerates fundamentals, filing evidence, valuation and thesis server-side. It reads tenant/user/Roth-scoped reviewed-thesis and Owner-account snapshots and maps the existing quote contract into identified price evidence.
- Symbol Research exposes this composition only through an explicit “Evaluate long-term evidence” action, preventing automatic duplicate provider use. The panel displays WAIT/INSUFFICIENT blockers, price provenance, model valuation and withheld amount/shares, with no execution control.
- Authenticated composition/presentation focused validation: 45 tests passed across endpoint, evaluator, UI, mobile, API inventory and security. Full `ci:verify` passed every stage with 23 lint warnings against the 26-warning baseline. Only offline fixtures were used; live provider, authenticated browser and production behavior remain unverified.
- On-demand long-term composition checkpoint: `6f58851b866c955c49115812f3c43d14b73876be`.
- A versioned long-term action policy is implemented but not yet invoked by the endpoint. It integrity-checks its full definition and permits a fixture BUY plan only when all six evidence gates pass, base-value margin of safety is at least 25%, Owner-reported cash is positive, and no unpriced holding blocks allocation analysis.
- Initial BUY sizing is capped at the lesser of 25% of Owner-reported cash or $50, assumes fractional shares, and is labeled `OWNER_REPORTED_UNVERIFIED_MANUAL_PLAN`. Existing target holdings produce HOLD with size withheld; other unpriced holdings produce WAIT. ADD/REDUCE/SELL remain disabled.
- Action-policy focused validation: 19 tests passed across policy, evaluator, authenticated composer and existing Decision Intelligence. Full `ci:verify` passed every stage with 23 lint warnings against the 26-warning baseline. Endpoint behavior remains WAIT until a separate integration checkpoint.
- Standalone long-term action-policy checkpoint: `b72aa13243a5df3940f1f79ef958dd654044793f`.
- The authenticated composer now applies that exact fingerprinted policy. Eligible empty-portfolio BUY output exposes the 25% threshold, base-value margin of safety, bounded amount/fractional quantity and reported-cash allocation impact. WAIT/HOLD and withheld sizing remain first-class outcomes.
- Research displays the policy version, action reasons, margin-of-safety math and `OWNER_REPORTED_UNVERIFIED_MANUAL_PLAN` classification. It contains no order, broker or execution control; recommendation authority remains false and Owner manual execution is required.
- Integrated policy focused validation: 25 tests passed across action policy, evaluator, authenticated endpoint, Owner UI and mobile Research. Full `ci:verify` passed every stage with 23 lint warnings against the 26-warning baseline. Results are local/offline qualified only.

## Phase 8 — Bounded opportunity discovery

- In progress. A pure staged-screening foundation evaluates at most 25 caller-supplied long-term candidates without provider acquisition or unrestricted scanning.
- Eight explicit stages cover supported issuer identity, fresh fundamental/live price evidence, aligned financial-quality metrics, suitable valuation, supplied liquidity evidence, portfolio compatibility, current filing/reviewed-thesis evidence and deterministic recommendation eligibility.
- Only fully evidenced `BUY`/`ADD` decisions can enter `QUALIFIED`; complete `HOLD`/`WAIT` decisions enter `WATCH`. Any missing stage enters `BLOCKED` with no ranking score, so absent evidence is never favorable.
- The transparent score uses only available financial-quality components, price-relative valuation and the already policy-gated decision. Non-positive prices or intrinsic values fail closed.
- Discovery has no recommendation authority, performs no acquisition, exposes no execution path and preserves `LIVE_BROKER_EXECUTION=NEVER`.
- Foundation checkpoint: `9a67f76382adce3fa4fc1f342857f1118c5f4bf0`.
- A source-shaped regression corrected the annual-growth integration to the actual Fundamental Evidence Packet contract (`growth.revenue`); synthetic field aliases are not accepted.
- Packet-contract correction checkpoint: `f5ddb8d5cf65d120ba79df9a857972a2fbb6beb1`.
- Focused validation: 24 tests passed across discovery, the SEC-shaped packet and long-term Decision Intelligence. Full `ci:verify` passed every stage with 23 lint warnings against the 26-warning baseline. Evidence is local/offline only; no provider, authenticated browser or production verification occurred.
- A GET-only organization-authenticated discovery boundary composes at most three unique supported issuers sequentially through the existing server-owned fundamental, quote, valuation, thesis-review, Owner-account and deterministic decision services. Browser-supplied scores, policies, recommendations and unsupported issuers are rejected before acquisition.
- The existing single-symbol decision route now shares the same composition service, preventing parallel decision logic. The Owner-account snapshot is read once for the discovery request and remains tenant/user/Roth-scoped.
- Liquidity requires a `LIVE` quote with positive observed volume and a versioned 100,000-share minimum; missing provider volume blocks ranking. Existing unpriced holdings block portfolio compatibility because concentration cannot be calculated safely.
- Endpoint/refactor focused validation: 44 tests passed across authentication, tenant isolation, GET-only behavior, query controls, staged discovery, shared single-symbol composition, AUTH.2 and API inventory. Wrong-tenant requests fail before repository access; the scoped Owner-account record is read once and passed through the exact organization/user/Roth scope.
- The generated inventory records 287 controlled functions and classifies this route as an organization-authenticated, organization-bound, controlled read with no mutation or CSRF path. The first full run exposed only the stale aggregate P3 count (286 versus 287); the focused security proof passed before that documented count was corrected.
- Authenticated discovery endpoint checkpoint: `063cd9f8dfce9dd79123c6f632b190726eb40304`.
- The existing Dashboard now leads with an Owner-triggered Long-term Opportunity Research panel. It never acquires on mount, uses the authenticated GET-only client boundary, and presents qualified, watch and blocked evidence with links into existing symbol Research.
- The panel explicitly states that the bounded issuer set is not continuous market scanning and exposes no order or execution control. It reuses the existing three-column layout, which collapses to one column under the established 760px mobile breakpoint.
- Owner-panel focused validation: 30 tests passed across UI/client transport, endpoint security, existing Dashboard behavior and mobile Research.
- Owner long-term discovery panel checkpoint: `e4d5c6ed5fc63fd2659aa3b2140c6697689e7b19`.

## Phase 10 — Continuous performance evaluation

- In progress. A pure recommendation-time evidence builder captures the deterministic long-term decision, verified issuer, SEC evidence references, price provenance, valuation range/assumption policy, matching reviewed-thesis fingerprint and Owner-account record reference.
- Generated timestamps do not change the Save Review fingerprint; decision price/as-of, source evidence, assumptions, account-record fingerprint and recommendation content do. The artifact labels VTI only as a planning benchmark with `NOT_CAPTURED` status until benchmark evidence is acquired.
- Only `BUY`, `ADD`, `HOLD` and `WAIT` decisions already eligible for human review can be saved. Incomplete decisions are explicitly ineligible.
- The append-only repository reuses tenant/team/user-scoped operator storage, requires exact Human Save Review, is content-idempotent and never updates original evidence. It stores no brokerage credentials or actual Owner execution claim and labels outcomes simulated-only.
- Recommendation-evidence focused validation: 15 tests passed across evidence fingerprinting, eligibility, append-only persistence, physical tenant/account scope and existing decision/thesis controls. No database connection or mutation occurred.
- Immutable recommendation-evidence foundation checkpoint: `dd4e90d9cf4698cce9a7c6b25e10a17e64a0664e`.
- A GET/POST organization-authenticated recommendation-record boundary now lists only tenant/user/Roth-scoped history and permits saves only to Owner/admin roles with CSRF and explicit Human Save Review.
- POST accepts only symbol, confirmation and the expected review fingerprint. Atlas reacquires/regenerates the complete decision server-side; custom recommendation/evidence input, unsupported issuers, ineligible decisions and stale fingerprints fail closed before persistence.
- The read-only long-term Decision Intelligence response now exposes only the server-derived Save Review eligibility, fingerprint and observation time needed for a later reviewed save. It still exposes no mutation or execution control.
- Recommendation-record API focused validation: 38 tests passed across CSRF/authentication, Owner authorization, tenant/account scope, exact staleness checks, ineligible decisions, shared composition, AUTH.2 and API inventory. The generated inventory records 288 controlled routes and classifies this boundary as an organization-authenticated read-and-mutation surface with CSRF required.
- Reviewed recommendation-record API checkpoint: `5ff9cf81d12382c77fdb85cb072e23895c5062bc`.
- Existing Symbol Research now integrates the complete Owner recommendation workflow: explicit evidence evaluation loads tenant-scoped history; eligible plans show identified entry price, proposed dollars, fractional shares and Owner-reported allocation context; Save Review opens a second confirmation dialog.
- Confirming Save Review sends only the symbol and server-derived fingerprint through the CSRF-protected API. The server regenerates the decision, while the UI refreshes immutable history and never exposes an order or broker control.
- Integrated recommendation workflow focused validation: 22 tests passed across UI, mobile Research, decision API and recommendation-record security.
- Integrated recommendation workflow checkpoint: `09a9de27ad4470e42c40f2b37e5dd3798e323fcc`.

## Phase 6 / 10 — Recommendation policy and review integrity

- Version 2 adds ADD for a position whose current value and reported cash are sufficient to calculate allocation. BUY and ADD use a 25% base-value margin of safety and size shares at the maximum entry price. The budget is capped at $50, 25% of reported cash and the remaining room under a 25% single-issuer allocation.
- REDUCE proposes trimming at most 25% of an existing position when its portfolio share exceeds 25% and the verified price is at least 20% above the high valuation estimate. The panel shows the minimum reduction price and estimated allocation before and after. These are initial model policy assumptions. Portfolios with other unpriced holdings require more evidence for sizing. Full SELL is pending explicit reviewed thesis invalidation evidence.
- Quote eligibility uses the provider's source timestamp, the existing 90-second freshness rule and a future-time check. Research shows saved recommendations with review time and identified price. History failures are independent of current evaluation, and duplicate confirmation clicks are suppressed.
- Save Review fingerprint v2 binds SEC financial content, filing SHA-256, source quote, valuation, reviewed thesis and account context. Repeated retrieval of unchanged SEC evidence leaves the fingerprint stable. The stored packet retains retrieval timestamps. Older records remain readable in history.
- The 78 focused tests include cross-endpoint evaluation and confirmation with an isolated identity fixture and real session-bound CSRF verification. Deployment authentication and tenant enforcement are outside the diff.
- Full `ci:verify` passed configuration, API controls, the full suite, lint, production build, performance and safety checks. Lint reported 23 warnings against the 26-warning baseline. This checkpoint is qualified with offline evidence.
- ADD, REDUCE and Save Review integrity checkpoint `9e0f70c1bcaca3170d2ee1a0a02e78427f51a371`.
- Policy v3 adds a full SELL for a held position under the previously Human Save Reviewed two-year operating-distress rule. The current identity-matched 10-K and aligned annual facts must show both operating losses and negative cash flow for the two consecutive years after review. Prior evidence must show positive FCF. The record preserves the prior review reference and source observations. Only growth suppression caused by nonpositive inputs is tolerated as a packet limitation for this exit path.
- The exit rule is included in the thesis review fingerprint and displayed among invalidation criteria. Existing filing-backed reviews are retained in history. Review the revised thesis once to apply its current criteria. A missing or unsuitable valuation alone provides no exit evidence.
- BUY and ADD reserve room under the allocation cap at the maximum entry price. All evaluations require an Owner-reported Roth snapshot dated within seven calendar days. The recommendation displays quote expiry, cited research, risks, invalidation criteria and open research gaps. SELL amounts are estimated gross proceeds for the reported quantity.
- Missing SEC numbers remain absent across normalization and derivation. The 93 focused tests cover source-shaped loss evidence, forged policy rejection, missing cash flow, stale accounts, conflicting filings, API review, security, and responsive Research.
- A source-shaped regression reproduced current-year FCF being valued with prior-year EPS when the SEC response omitted the latest EPS. The valuation now binds both inputs to the fiscal period and accession of the latest annual filing and requires a share count as of that period or later.
- The final diff passed 97 focused tests and all `ci:verify` stages. Lint reported 23 warnings against the 26-warning baseline. The recommendation workflow is qualified offline. Authenticated application acceptance and production behavior remain pending.
- Reviewed SELL and valuation alignment checkpoint `d8c4757b2893d9759127c1b3b5e0b0ded59a87df`.

## Phase 10 — Manual forward price observation

- Save Review can attach one VTI baseline from the bounded existing provider adapter after the server has verified the reviewed fingerprint. It requires a source-observed LIVE USD quote with the ARCX MIC and a source time within 90 seconds of the issuer quote. Benchmark acquisition failures leave `NOT_CAPTURED`. Historical records retain their original baseline status.
- The existing recommendation records API supports explicit Owner/admin forward capture. It verifies the scoped saved record before any provider call. The captured issuer quote must come from the original provider and at least 24 hours after its original source time. A stored benchmark baseline permits one additional paired quote.
- Atlas appends at most one observation per recommendation and UTC source date using the existing scoped operator store. The original recommendation remains immutable. The authenticated Research history offers on-demand reads and capture, with independent issuer movement, VTI movement and percentage-point difference where available.
- The comparison is quote-based price movement. Fill simulation, execution costs, distributions, splits, drawdown and actual Owner outcomes require additional evidence. No automatic scheduling or live provider validation has been performed.
- Focused validation passed 72 tests, including documented provider-shaped identity assertions, scoped API access, rejection of input prices, append-only deduplication, price math and Owner-triggered Research presentation.
- Full `ci:verify` passed all stages with 23 lint warnings against the 26-warning baseline. Qualification used offline fixtures. No actual investment outcome is inferred.
- Vanguard and its SEC shareholder report identify VTI as Vanguard Morningstar Total Stock Market ETF. The registrant is Vanguard Index Funds (`0000036405`) and the NYSE listing uses `ARCX`. [Fund profile](https://investor.vanguard.com/investment-products/etfs/profile/vti) · [SEC shareholder report](https://www.sec.gov/Archives/edgar/data/36405/000110465926102230/R2.htm) · [NYSE listing](https://www.nyse.com/quote/ARCX:VTI)
- Forward-price observation checkpoint `383acf5a8b212217f22f3c9678d1edadb3a2d695`.

## Phase 9 — Manual fundamental monitoring

- Hardened the existing notification repository before reuse. Stored notification scope is bound to authenticated organization, team and user. Creation is insert-only. Duplicate lookup uses the physical scope and preserves an existing notification's read or archived state. The generic notification endpoint reserves the fundamental-alert ID namespace for server-derived events.
- Portfolio checks one supported symbol from the Owner's saved Roth IRA snapshot after an explicit action. The authenticated mutation requires Owner/admin membership, CSRF and server-owned filing evidence. It compares aligned annual revenue, operating income, net income and free cash flow. It surfaces freshness and comparability limits; the reviewed thesis-exit rule can trigger a cited alert.
- Alerts are keyed by account scope, issuer, event class and filing accession and use the existing preference-aware in-app channel. Portfolio exposes on-demand checks and saved alerts. Scheduled monitoring, quarterly earnings events, concentration/valuation alerts and live delivery acceptance remain pending.
- Focused validation passed 69 tests across financial evidence, tenant isolation, controlled API inventory, portfolio presentation and notifications. The notification-scope tests passed independently before monitoring was wired. Validation used fixtures and mocked persistence.
- Full `ci:verify` passed all stages with 23 lint warnings against the 26-warning baseline. The new route is recorded as an organization-authenticated mutation with CSRF required, and the source inventory contains 289 routes.
- Fundamental monitoring checkpoint `37ea84d43e519637838c827e1eb5e4544bdf2698`.

## Phases 2 and 3 — Additional company and fund research

- Microsoft identity accepts the two SEC-documented names, `MICROSOFT CORP` and `MICROSOFT CORPORATION`. It still requires exact issuer CIK and ticker. CIKs containing nonnumeric characters fail closed. [SEC filing index](https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/0001193125-26-323660-index.htm) · [SEC cover data](https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/R1.htm)
- The Microsoft research valuation uses the lower of the two identity-bound, aligned annual diluted GAAP EPS observations with explicitly assumed bear, base and bull multiples. It exposes its methodology, finance-lease and earnings-quality limitations and cited fiscal periods. It remains ineligible for actionable decisions pending lease-adjusted cash-flow and earnings-quality qualification. [Microsoft annual filing](https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/msft-20260630.htm)
- VTI and QQQ now have dated fund research profiles on the existing symbol Research routes, with issuer identifiers, index methodology, expense ratios, select holdings, concentration and shared disclosed holdings. Their sources cover different reporting dates and partial holdings, so Atlas withholds full weighted overlap. Fund profiles are outside company valuation, company-thesis and governed-trading evidence. VTI identity is shared with the existing comparison benchmark.
- Focused validation passed 87 tests across issuer identity, Microsoft scenarios, ETF presentation, missing evidence, valuation/regression checks, benchmark and governed evidence isolation. Fund facts were reviewed from public issuer and SEC documents; automated checks used local fixtures.
- Full `ci:verify` passed all stages. The full Vitest result recorded 306 test files with no failures. Lint reported 23 warnings against the 26-warning baseline.
- Microsoft and ETF research checkpoint `0b2e50597b6be6e24a322adcf22d8a4a25a0be36`.

## Phase 6 — Direct allocation with a VTI holding

- The existing Owner evaluation and Save Review can size a candidate when the only other reported position is VTI. The server requests at most one additional ARCX USD quote through the identity-bound benchmark adapter. Admission requires the same source-observation freshness window as the candidate quote. Other unpriced holdings still withhold exact amounts and shares.
- Policy v4 uses the market value of reported VTI shares in direct-issuer allocation and evaluates the proposed purchase at the limit price. Fund look-through exposure is explicitly excluded. The quote, timestamp and value are included in the immutable review fingerprint. Save Review reuses the validated VTI quote as the optional forward benchmark baseline and checks both quote expirations. Opportunity discovery keeps its existing request budget and requires no additional quotes.
- Focused checks passed 62 tests across policy, authentication, scope, API controls, records, discovery and UI. A targeted rerun of 26 tests passed after adding strict rejection of a missing or unidentified candidate-quote source. Validation used offline fixtures and time-controlled isolated sessions. Production authentication and membership controls remain in force.
- Full `ci:verify` passed all stages with 23 lint warnings against the 26-warning baseline. VTI pricing checkpoint `f284dc0c89d7b7842e39a8341fd30ba38eb6bd42`. Authenticated browser and production acceptance remain pending.

## Phase 6 — Manual share sizing

- Policy v5 replaces six-decimal share plans with Fidelity’s published three-decimal fractional quantity format and $1 fractional minimum. The proposed purchase amount is the rounded cost of the planned quantity at its entry limit. Existing cash tranches and concentration limits remain binding. [Fidelity fractional-share rules](https://www.fidelity.com/learning-center/trading-investing/fractional-shares)
- The existing, tenant/user/Roth-scoped Owner snapshot now records manually confirmed fractional eligibility by symbol using the existing Human Save Review. Unconfirmed and legacy snapshots can plan whole-share quantities only. A cited SELL can still be reviewed when a full exit quantity is unrepresentable, with exact quantity and proceeds withheld.
- Focused validation passed 78 tests across the calculation, existing authenticated routes, Owner inputs, separation, recommendation records, discovery, responsive presentation and API controls. Targeted lint and whitespace checks passed. No brokerage connection, production authentication change or account operation occurred.
- Full `ci:verify` passed every stage with 23 lint warnings against the 26-warning baseline. Manual sizing checkpoint `5b7fafe240201839dabbbca6f0b091c6b7f6693b`. Validation was offline. Current quotes, authenticated application acceptance and production operation remain unverified.

## Phases 3 and 6 — Microsoft finance-lease valuation

- Fixed the issuer-prefix assumption for one EDGAR-verified Microsoft filing. Admission requires the exact CIK, accession, form and primary document. Unverified substitutions fail before acquisition. Subsequent filings with a different prefix will need independent binding. [SEC filing index](https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/0001193125-26-323660-index.htm)
- The existing valuation and recommendation composer compare aligned annual earnings multiples with a lease-investment cash-flow multiple. Separate calculations show cash after principal and the investment proxy after newly leased assets. The scenario uses the lower modeled estimate. A complete fresh packet is required for eligibility, followed by the existing current-price, thesis, account and Human Save Review gates. The exact lease facts are bound into review fingerprints. Incomplete evidence can still show a research-only historical earnings scenario. [SEC cash-flow statement](https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/R6.htm) · [SEC lease footnote](https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/msft-20260630.htm) · [FASB lease taxonomy](https://www.fasb.org/leases_1)
- SEC packet retrieval dates preserve successful source acquisition times on cache hits. Filing age is calculated separately at evaluation. The test fixture uses reported annual cash and lease amounts and synthetic diluted share counts, interim coverage and price. Focused validation passed 69 tests, including the exact archive tuple, stale and conflicting evidence, model math and a Microsoft fixture flowing through existing human-review recommendation gates. Live Microsoft packet, current quotes and authenticated UI remain unverified.
- Full `ci:verify` passed every stage, including API inventory, the full suite, lint, build and performance. Lint reported 23 warnings against the 26-warning baseline. Microsoft valuation checkpoint `ecb7a45809f4679a063669776f5d6d3b7fd80cf2`.

## Phase 2 — Sea annual foreign-issuer evidence

- The existing authenticated fundamental endpoint accepts Sea Limited annual research under its verified SEC CIK, ticker, NYSE listing and ADS ratio. It accepts U.S. GAAP and USD annual or instant values from 20-F filings. A 6-K supplies metadata only and cannot make annual data look fresh. Class-specific share totals and generic ratios remain unavailable, with no valuation, recommendations, thesis writes or filing-excerpt extraction added to the foreign profile. [SEC cover](https://www.sec.gov/Archives/edgar/data/1703399/000114036126015366/R1.htm) · [SEC annual filing](https://www.sec.gov/Archives/edgar/data/1703399/000114036126015366/ef20067274_20f.htm)
- Existing Research displays the profile and preserves technical data as separate evidence. An absent filing now fails safely in the shared archive URL builder. It can no longer turn the existing evidence read into an internal error.
- Focused fixture validation covered wrong-tenant and unauthenticated requests, GET-only scope, foreign-thesis rejection before acquisition, currency and calendar checks, cache timestamps and filing provenance, the 6-K distinction, stale evidence and the responsive Research component. Of 61 tests in the broad focused run, the missing-filing error was the only failure. After repair, all 13 targeted endpoint and client tests passed, with 10 final Sea integration and Research tests passing after the response contract was finalized. No live issuer acquisition or browser session was used.
- Full `ci:verify` passed every stage with 23 lint warnings against the 26-warning baseline. Sea annual-evidence checkpoint `14cca12312a11f6aa77a740cbf4908ed82ebab0a`.

## Phase 6 — VTI accumulation in the Owner recommendation workflow

- The separated Roth IRA snapshot can now record an optional VTI target allocation through the existing two-step Owner Save Review. The existing Decision Intelligence and recommendation-record endpoints accept VTI only for the fund policy and preserve authentication, organization/user scope, CSRF and immutable review records.
- The fund policy requires an explicit current target, reported cash and a cash-only or cash-and-VTI portfolio, a fresh identity-bound ARCX USD quote and sufficiently current source-linked fund evidence. It uses existing cash limits and the manual Fidelity share rules. BUY and ADD stop at the reviewed target and the price reference defines the manual entry limit. HOLD, WAIT and early abstention cover unmet prerequisites. Other holdings require an expanded valuation boundary. The flow uses fund allocation evidence and withholds company intrinsic valuation. [Vanguard fund and holdings profile](https://advisors.vanguard.com/investments/products/vti/vanguard-total-stock-market-etf)
- VTI uses the existing Research evaluation and Human Save Review. The record binds the fund and allocation evidence. Its forward observations report absolute price movement with no self-comparison. Distributions, execution prices and costs remain outside this measure. QQQ retains fund research coverage.
- Focused validation passed 73 tests, including authenticated and read-only evaluation, tenant rejection, scoped sizing, abstention, stale marks, manual terms, Review fingerprints and the Research UI. A targeted 14-test rerun passed after adding the VTI forward-observation regression. No live quote, authenticated browser or production validation occurred.
- Full `ci:verify` passed every stage. Vitest recorded 308 test files with no failures, and lint reported 23 warnings against the 26-warning baseline. VTI accumulation checkpoint `a6d8fc8d8d254ed2f798cd51dc927201ced1272c`.

## Phases 8 and 11 — Owner opportunity review

- The existing Dashboard's Owner-triggered check defaults to VTI, AAPL and MSFT. Explicit supported issuer selection and the three-symbol maximum remain available. VTI uses the existing fund allocation policy and company candidates retain their valuation and quality gates. The Dashboard displays exact proposed amount, shares and entry limit when evidence qualifies, with a direct link to Research for review.
- The authenticated read uses one scoped account snapshot and can reuse the validated VTI mark in company allocation calculations. It never initiates a second mark request for a VTI holding. Results that expire during the combined evaluation abstain before their size is presented. Existing quote-source validation and Owner Save Review remain in force.
- Focused validation passed 38 tests across the bounded read route, tenant isolation, guarded access, ranked and timed proposals, VTI mark reuse, responsive presentation and API inventory. Public source evidence remains dated and no live market or authenticated browser validation occurred.
- Full `ci:verify` passed every stage. Vitest recorded 308 test files with no failures. Lint reported 23 warnings against the 26-warning baseline. The Dashboard checkpoint is the commit introducing this entry. The protected original remains at `f1c5faa1593b8ed9c9d1051b5d8ba2b46a3be6f0` with five tracked modifications and 65 untracked entries. Its porcelain inventory hash continued to match `656fa0bc587b7561050a042b587de5853abb1238b375dd9c880caf1619866cb1`.

## Phase 9 — Manual VTI allocation check

- Portfolio can compare a saved VTI holding with the Owner's reviewed Roth IRA target. The existing Owner/admin and CSRF-protected handler reuses the allocation evaluator, reads the scoped snapshot once and requests at most one identity-bound ARCX USD quote. Stale or incomplete evidence and unpriced holdings withhold a result. The check compares direct allocation at the same two-decimal percentage precision displayed to the Owner.
- An above-target result can create one preference-aware in-app notification per scoped snapshot and event class. The dedicated ID prefix is reserved against generic client creation. The result shows target, measured allocation and quote provenance. The alert history includes filing and allocation notices. The workflow is manual and supplies no execution authority.
- Focused validation covered both monitoring paths, VTI sizing, notification controls, API inventory and Portfolio. The final monitor rerun passed all 10 tests after the missing-bearer fixture preserved the JSON content type to isolate the authentication gate. The other four suites passed their 22 tests on the first run. Targeted lint passed. Live market and authenticated browser acceptance remain pending.
- Full `ci:verify` passed configuration, API inventory, the full suite, lint, build and performance. Lint reported 23 warnings within the 26-warning baseline. VTI alert checkpoint `22bf5ea07be5c74378a4b92b7edb942e33256234`.

## Phase 9 — Manual company concentration check

- Portfolio adds a separate Owner-triggered direct company concentration check using the existing single-issuer limit. It requires a current reviewed Roth snapshot, reported cash and the selected company as the only security or alongside VTI. The company quote must be current, in USD, and bound to the watchlist provider identity or verified issuer MIC. A VTI position adds at most one aligned ARCX USD quote after the company quote qualifies. The calculation includes the direct VTI market value and excludes indirect fund exposure.
- An above-limit result creates a preference-aware allocation alert with quote provenance, deduplicated by snapshot, symbol and event class. The check withholds the alert when the portfolio is incomplete, a quote is stale, or the listing, currency or provenance differs. The filing check remains available independently. All checks retain the existing Owner/admin, tenant and CSRF controls.
- Focused validation passed 70 tests across monitoring, Portfolio, company and fund decisions, quote reuse, notification boundaries and API inventory. Targeted lint passed. Provider handling and production acceptance remain unverified with live inputs.
- Full `ci:verify` passed configuration, API inventory, the full suite, lint, build and performance. Lint reported 23 warnings within the 26-warning baseline. Company concentration checkpoint `db902c245c323ddad0b40442a32d0209195491ed`.

## Phase 9 — Manual valuation range check

- The existing Portfolio holding monitor supports on-demand AAPL and MSFT valuation checks for a saved current Roth holding. The same deterministic valuation and entry-limit calculation used for recommendations also drives this review. Fresh issuer-bound annual evidence and a qualified valuation are checked before requesting one identity-bound USD quote.
- When price is at or below the modeled limit, Atlas can create a preference-aware in-app review alert. The alert deduplicates by scoped snapshot, issuer, filing and model version. The Portfolio result cites the SEC filing, quote source and time, model base value, and margin-of-safety threshold. It exposes no trade sizing or execution action.
- The focused suite passed 57 tests. After aligning fixture evaluation, filing and quote timestamps and adding a complete Microsoft case, all 17 monitor tests passed. Targeted lint passed. Live quotes and authenticated browser acceptance remain pending.
- Full `ci:verify` passed configuration, API inventory, the full suite, lint, build, performance, and safety scans. Lint reported 23 warnings within the 26-warning baseline. The valuation-monitor checkpoint is the commit introducing this entry.

## Phase 6 / 10 — Company quote identity across recommendations and observations

- Company Decision Intelligence requests an explicit listing from the existing provider adapter. Recommendation eligibility, discovery, Save Review and holding checks require a current source-observed USD quote for a compatible listing MIC and fail closed on fallback, stale and unbound data. The normalized decision-time price preserves MIC and currency in the immutable evidence. Tests use the real Twelve Data adapter with an offline HTTP response fixture, including incorrect listing and currency.
- Company forward observation requests the same verified listing and requires both marks to agree on provider, MIC and currency. Older records remain readable. A record lacking decision-time MIC or USD evidence cannot append a performance observation. The default adapter requires a configured identity-capable quote source for this path. Provider entitlements and production configuration were not changed or tested.
- Focused validation passed 79 tests. A final 12-test authenticated-composer rerun passed with a specific regression that Save Review refuses the mismatched listing before persistence. Targeted lint passed. Full `ci:verify` passed configuration, API inventory, the full suite, lint, build, performance and safety scans. Lint reported 23 warnings within the 26-warning baseline. The quote-identity checkpoint is the commit introducing this entry.

## Phases 6, 8 and 11 — Dashboard reviews for held companies

- The existing Owner-triggered Dashboard check surfaces review-eligible HOLD, REDUCE and SELL for evaluated positions in the current Owner-reported Roth snapshot. The existing scoped GET reads the account once, uses the same three-symbol maximum and adds no quote or SEC acquisitions. Holding reviews remain separate from the purchase ranking. A quote that expires before the combined response cannot produce a holding review.
- The cards show the policy reason, quote source, listing and observation time. Proposed sale shares, estimated proceeds and any minimum sale price appear only when supported by the deterministic policy. A SELL with unavailable exact sizing shows the reason and a Research link. Research retains the existing Human Save Review and has the current decision controls.
- Focused validation passed 61 tests across eight suites. The final three touched suites passed all 20 tests, including HOLD, REDUCE, scoped SELL, missing sizing, and expiry. Targeted lint and full `ci:verify` passed, with 23 warnings within the 26-warning baseline. Browser, live quote and production acceptance remain pending. The Dashboard holding-review checkpoint is the commit introducing this entry.

## Phase 9 — SEC evidence gaps in holding checks

- The existing Owner-triggered filing check now reports stale or unavailable SEC financial evidence independently of thesis invalidation or financial deterioration. It reuses the same SEC packet, exposes the check time and supported filing age when known, and performs no additional acquisitions. Incomplete individual metrics alone retain the prior limitations.
- Eligible gap alerts use the existing preference-aware in-app path and atomically deduplicate by the scoped Roth snapshot, issuer and source. Cross-issuer packets, unheld symbols and invalid sessions cannot create a gap alert. There is no scheduler or external delivery.
- Focused validation passed 73 tests across seven suites. The final monitoring and Portfolio rerun passed 26 tests. Full `ci:verify`, targeted lint and whitespace checks passed. Lint reported 23 warnings within the 26-warning baseline. Recorded evidence is offline only. The SEC evidence-gap checkpoint is the commit introducing this entry.

## Phases 6 and 8 — Shared pricing for a held VTI position

- A Dashboard check that includes VTI can use its single quote slot to value a reported VTI holding for eligible company sizing when the independent VTI allocation policy stops before acquisition. This covers a missing VTI target or a portfolio that includes the candidate company. The request shares the mark across eligible company evaluations and never retries after the fund path already attempted its quote.
- The additional mark still requires a current source-observed ARCX USD quote aligned with the company quote. It only supports direct holding valuation within the current three-symbol scan. The VTI allocation decision retains its own eligibility requirements. Separate company-only scans and Research Save Review behavior are unchanged.
- Focused validation passed 61 tests across seven suites, including shared-request and failed-attempt regressions, company sizing, immutable review, and guarded API coverage. Targeted lint, full `ci:verify`, and whitespace checks passed. Lint reported 23 warnings within the 26-warning baseline. The shared VTI quote checkpoint is the commit introducing this entry. Live quote, authenticated browser and production verification remain open.

## Phase 11 — Quote expiry in the open Owner Dashboard

- Dashboard purchase, sale and fund sizing terms now disappear when the evidence quote expires, including if the page remains open. Missing validity timestamps withhold terms. The existing evaluation results retain their reasons, quote provenance and Research links. Only another manual evaluation can show fresh terms.
- Expiry uses the server deadline and a local timer. It initiates no data acquisition. Timer callbacks are cleaned up when results change or the view is unmounted. Server-side decision eligibility and Human Save Review remain the authority.
- Focused validation passed 42 tests across six suites. The final six Dashboard tests passed with a simulated clock, including staggered expiry, absent expiry and no automatic fetch. Full `ci:verify` passed all stages with 23 warnings against the 26-warning baseline. The Dashboard expiry checkpoint is the commit introducing this entry.

## Phases 4 and 11 — Historical thesis and planning review date

- Symbol Research keeps a previously reviewed thesis timestamp and saved invalidation criteria available if the current financial or valuation evidence is insufficient. This is historical display from the existing scoped history, with current evidence still required for Human Save Review.
- The next suggested review is 90 days after the immutable Owner review timestamp. Legacy stored versions use their persisted record creation time when available. A draft date never starts the clock. The planning cadence creates no notifications, writes or recommendation eligibility and does not alter the timestamp used by thesis invalidation.
- Focused validation passed 77 tests across nine suites. The final thesis engine and presentation rerun passed eight tests covering due-date boundaries, legacy history, evidence gaps and read-only behavior. Full `ci:verify` passed every stage with 23 lint warnings within baseline. The historical thesis checkpoint is the commit introducing this entry.

## Phases 8 and 11 — Owner selection in bounded discovery

- The Dashboard lets the Owner choose up to three symbols from existing supported company issuer records and VTI. VTI, AAPL and MSFT remain the defaults. The read-only endpoint enforces the same maximum and rejects unsupported or duplicate requests before acquisition. QQQ remains available in Research and SPCX remains research-only.
- Selection alone does not request data. Changing symbols clears the previous result. Issuers without a qualified valuation, reviewed thesis and required context remain subject to the same abstention rules.
- Focused validation passed 43 tests across six suites, including selection bounds, no automatic fetch, tenant scope, plan eligibility and quote reuse. Targeted lint and full `ci:verify` passed, with 23 warnings within baseline. The discovery-selector checkpoint is the commit introducing this entry.

## Phase 3 — NVIDIA historical earnings research

- Symbol Research uses the lower of two consecutive, issuer-bound annual GAAP diluted EPS observations as a historical anchor. The initial 15×, 20× and 25× scenario multiples are illustrative assumptions. The model treats the filed customer concentration and export risks as limitations and withholds a market-price comparison. Both actual EPS values in the SEC-shaped test fixture are from the annual comparative filing. [NVIDIA FY2026 Form 10-K](https://www.sec.gov/Archives/edgar/data/1045810/000104581026000021/nvda-20260125.htm)
- The profile is explicitly research-only. It abstains for stale or mismatched evidence, incompatible annual periods or units, and annual filings older than its 400-day policy. It cannot enable an actionable recommendation, create a reviewed thesis for the historical-only model, or run a holding valuation alert. A targeted hypothetical-loss test proves that the profile guard also blocks SELL when the independent distress rule would otherwise match.
- Focused validation passed 55 tests across seven suites. The final NVIDIA, Microsoft and holding-monitor set passed 29 tests. Full `ci:verify` and targeted lint passed. Lint reported 23 warnings within the 26-warning baseline. The NVIDIA research checkpoint is the commit introducing this entry. SEC filing research is distinct from live packet or application verification.

## Phase 3 — NVIDIA comparative filing and cash conversion

- The research-only NVIDIA model requires both diluted EPS figures from the same current annual comparative filing. This guards against inadvertently pairing older per-share accounting bases. The illustrative multiples and scenario arithmetic carry forward in profile v2.
- Research now shows operating cash flow divided by net income from exactly aligned annual observations, with the source filing linked. The ratio uses filed cash flow and GAAP net income, excludes capital spending, and remains separate from the EPS valuation. Unaligned observations or nonpositive net income withhold cash conversion for that year. The FY2026 and FY2025 fixtures reconcile to 85.55% and 87.94%. [NVIDIA FY2026 Form 10-K](https://www.sec.gov/Archives/edgar/data/1045810/000104581026000021/nvda-20260125.htm)
- Focused validation passed 72 tests across eight suites. Targeted lint, whitespace checks and full `ci:verify` passed. The cash-conversion checkpoint is the commit introducing this entry. Tests used offline fixtures and did not qualify live provider behavior.

## Phases 6, 8 and 11 — Shared quote deadline for Owner review

- Long-term discovery, Research and the Save Review endpoint use the earliest valid expiry of the target quote and any portfolio quote used. A missing or invalid deadline blocks actionable terms. Discovery withholds proposals if a supporting quote expires during the scan, and the Dashboard withdraws open purchase and sale terms at that deadline.
- An open Research review closes when the decision evidence expires. The view retains the previous evaluation and its reasons, withdraws proposed terms, and requires an explicit refresh to open a new review. Timers trigger no provider requests. The server independently checks validity before optional benchmark acquisition and again before saving.
- Focused validation passed 58 tests across eight suites. The three API suites passed 26 tests after adding the early deadline check, and the final records suite passed all 10 tests. After updating an older VTI UI fixture to include the quote deadline, all 21 presentation tests and full `ci:verify` passed. Lint reported 23 warnings within baseline. The shared quote deadline checkpoint is the commit introducing this entry. Live quote and authenticated application acceptance remain pending.

## Phase 2 — Check Point annual foreign-issuer research

- The existing authenticated Research read supports CHKP under SEC CIK `0001015922`, its Nasdaq-listed ordinary-share identity, and the audited USD U.S. GAAP 20-F reporting basis. The existing annual normalizer preserves aligned periods and source accessions. A 6-K remains disclosure metadata and cannot refresh annual evidence. [SEC cover](https://www.sec.gov/Archives/edgar/data/1015922/000117891326001932/R1.htm) · [FY2025 Form 20-F](https://www.sec.gov/Archives/edgar/data/1015922/000117891326001932/zk2634942.htm) · [6-K filing detail](https://www.sec.gov/Archives/edgar/data/1015922/000117891326004953/0001178913-26-004953-index.htm)
- CHKP stays outside the decision, discovery and thesis-write routes. The research profile retains the existing restrictions on generic ratios and share-class totals. Source-shaped fixture values cover revenue, diluted EPS and derived operating cash flow less capital expenditure. The public filing review and offline fixtures do not qualify a live Company Facts packet.
- Focused validation passed 56 tests across seven suites. Targeted lint, whitespace checks and full `ci:verify` passed. The Check Point research checkpoint is the commit introducing this entry.

## Non-negotiable boundaries

- `LIVE_BROKER_EXECUTION=NEVER`; manual Fidelity execution only.
- Fundamental and AI research have no governed trading or paper-decision authority.
- Preserve tenant/account isolation, human approval gates, 1% trade risk, 6% portfolio heat, candle-finality controls, EDGE.2 manual-only restrictions and PA.4 unqualified status.

## Master completion inventory

Startup authority is clean checkpoint `4d6abc090232f345d72242590ae2390352688bf0`. The protected original is at `f1c5faa1593b8ed9c9d1051b5d8ba2b46a3be6f0` with five tracked modifications, 65 untracked entries and the matching status-inventory hash.

| Essential requirement | Status | Remaining proof or work |
| --- | --- | --- |
| Locally scoped identity, paper-only, Human Save Review and API controls | COMPLETE_AND_QUALIFIED | Retain integrated regression coverage. Production acceptance is tracked separately. |
| Fundamental statements and filing research | IMPLEMENTED_ACCEPTANCE_PENDING | Apple has prior live SEC evidence. Broader profile contracts need candidate live acceptance. |
| Industry and issuer suitability with reusable valuation routing | PARTIALLY_IMPLEMENTED | Research, discovery and decisions share suitability policy. Specialized balance-sheet evidence and approved models for additional profiles remain. |
| Business-quality and thesis research | IMPLEMENTED_ACCEPTANCE_PENDING | Approved company profiles compare aligned annual figures, SEC excerpts, and model assumptions from the existing scan. Authenticated use and live model-assisted interpretation remain. |
| Genuine AI research runtime | BLOCKED_EXTERNAL_AUTHORIZATION | Server-side Owner approval, model pinning, atomic usage reservations and output limits are implemented. Live activation and controlled quality testing require an approved runtime. |
| Broad staged opportunity discovery | PARTIALLY_IMPLEMENTED | The registered universe has 11 companies and two ETFs. Company ranking uses existing evidence and eligibility gates. Production quota observability and coverage across additional business models remain. |
| Long-term and swing decision workflows | IMPLEMENTED_ACCEPTANCE_PENDING | AAPL, MSFT and VTI use the complete marked Roth IRA denominator and earliest expiry. The existing swing workflow remains separate. Authenticated acceptance remains. |
| Portfolio intelligence | IMPLEMENTED_ACCEPTANCE_PENDING | Direct allocations, concentration, capital, dated VTI overlap and alternative cash use are available for the bounded Owner portfolio. Complete fund holdings and broader sector or stress coverage require new evidence. |
| Monitoring and notifications | BLOCKED_EXTERNAL_AUTHORIZATION | Daily enrollment, revocable leases, quota reservation, deduplicated in-app delivery and recovery are implemented. The private scheduler and live delivery remain disabled pending approval. |
| Reproducible forward performance | PARTIALLY_IMPLEMENTED | Immutable price observations, split-adjusted cash-inclusive returns, and a per-review WAIT comparison with cash are supported. Verified corporate-action provider data, broader abstention and swing evaluation, and a sufficient sample remain. |
| Sufficient forward observation sample | NOT_IMPLEMENTED | Requires elapsed time and retained qualified observations. |
| Integrated Owner Dashboard, Research and review | IMPLEMENTED_ACCEPTANCE_PENDING | Locally qualified flows need end-to-end authenticated acceptance in an environment serving the candidate. |
| Candidate live identity, SEC, quotes and persistence | IMPLEMENTED_ACCEPTANCE_PENDING | Establish a configured candidate environment and authorized Owner session. Preserve the prior verified Apple acquisition evidence. |
| Production activation | BLOCKED_EXTERNAL_AUTHORIZATION | Requires explicit release authorization after candidate acceptance. |

### Registered research and model readiness checkpoint

- Shared issuer suitability gates company valuation by issuer, approved assumptions version, and research-only status. AAPL and MSFT are company decision profiles. NVDA remains research-only. The lender and insurer profiles require specialized evidence. Foreign annual research and ETF evidence remain separately classified. [Nu filings](https://www.sec.gov/Archives/edgar/data/1691493/000129281426002166/nuform20f_2025.htm) · [IGI filings](https://www.sec.gov/Archives/edgar/data/1794338/000179433826000012/igic-20251231.htm)
- Dashboard screening is an explicit authenticated GET on the existing discovery function. It processes at most two registered securities per page, sequentially. Company evidence uses normalized SEC packets and aligned annual margins and growth, plus dated leverage. ETFs use dated holdings, fees and index evidence. Screening itself has no quotes, personal account reads, ranking, actionable terms, recommendation authority or trading authority. The SEC client honors Retry-After within its instance, and a rate limit or timeout stops the current screen batch. Deployment-wide request coordination and real provider outcomes require acceptance.
- The existing Atlas AI route supports an Owner-only, CSRF-protected investment request with just a registered symbol and organization scope. The server prepares bounded public evidence. A provider may select only existing supported topic IDs. Atlas supplies the wording and citations, excludes portfolio/account data and denies all decision and execution authority. No model is active in the candidate. The analysis is limited to guided evidence review for one issuer.
- To evaluate a runtime, first confirm an approved existing CPU-capable host or explicitly authorize a hosted provider. Local Ollama supports structured output. Local startup latency, memory, throughput, model license, grounding quality and availability at the Atlas host need measurement. Installed process names do not establish an approved reachable runtime. CPU-only evaluation avoids GPU activation and per-token billing, while host resources still have a cost. A hosted model can remove local compute dependencies but requires a separate project and credentials, latency and availability checks, and token limits. Illustratively, 100 requests at 2,000 input tokens and 200 billed output tokens each would cost about $0.24 in standard GPT‑5.4 mini token fees at the cited rates. Real usage depends on actual billed input and output. A ChatGPT subscription does not by itself configure Atlas API billing. [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs) · [OpenAI model pricing](https://developers.openai.com/api/docs/models/gpt-5.4-mini) · [Billing details](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform)
- Runtime activation requires server-side adapter and model selection, independent usage authorization with bounded tokens and a tenant budget, a response timeout and no tool access, secure configuration for any endpoint or credentials, and fixture plus controlled live grounding evaluation. The runtime receives public evidence only. Model choice, cost, latency, quality and acceptance are pending.
- Validation passed for the 88-test research and decision set and the 13-test focused advisory and mounted Research set. Full `npm run ci:verify` passed configuration, API inventory, tests, lint, build, performance, migration safety and sensitive scans. Lint reported 23 warnings within baseline. Exact checkpoint `bccfa851e634367fb171091b7bc3f55cb8b83d79`. Evidence is offline fixture and source qualification.

### Portfolio decisions, holding alerts and forward review checkpoint

- The same Dashboard evaluation presents the scoped Owner-reported Roth IRA snapshot, available cash, holdings and current quote-backed direct allocations. It requires a complete marked denominator and withdraws aggregate and indirect exposure when any required mark expires. Dated partial VTI holdings show a snapshot-implied contribution to overlapping direct holdings. Qualified and watch candidates surface reasons, risks and current quote provenance. Blocked candidates show insufficient evidence and withhold proposed terms. The presentation performs no additional provider requests and does not change sizing eligibility.
- The existing manual holding check flags an annual weighted-average diluted share-count increase of at least 5 percent only when both periods are positive, consecutive and sourced from the same current comparative annual filing. Existing thesis invalidation and annual deterioration alerts retain priority. The new event requires human review of the cause and uses the existing scoped accession deduplication and in-app preference controls. It does not start a schedule or establish live notification delivery.
- Saved recommendation history recomputes price movement, VTI comparison coverage and sampled drawdown from immutable, compatible post-review marks. Cross-record, malformed and conflicting observations are excluded. Current price-only comparisons omit dividends, splits and execution costs, and the maximum 25 saved observation window cannot establish strategy reliability or actual account performance.
- Validation passed 63 tests across seven targeted suites and 19 tests in the final two discovery suites. Full `npm run ci:verify` passed configuration, API controls, tests, lint, production build, performance, migration safety and sensitive scans. Lint reported 23 warnings within baseline. This checkpoint begins at the commit introducing this heading. Evidence is offline fixture and source qualification.

### Candidate configuration and rollback

- The changes since the released baseline require no change to tracked migrations, package manifests, dependency lockfile or Netlify deployment configuration. The candidate reuses signed Owner authentication, organization membership and scoped persistence. Configure the candidate host securely with `NETLIFY_IDENTITY_URL` or the existing deployment-derived identity configuration, `SEC_USER_AGENT`, an identity-capable quote provider and an authorized test persistence connection. Keep investment AI off until an approved runtime and budget are independently verified.
- Record the deployed artifact and applicable configuration before a separately authorized release. If rollback is needed, restore the previously authorized artifact and configuration, then verify authentication and scoped reads. Preserve all immutable recommendation, thesis, observation and alert records.
- In the authenticated candidate, use Dashboard screening, open Research, compare the filed evidence and valuation, and evaluate the scoped manual portfolio. Verify that absent and expired evidence withholds actionable terms. With explicit human confirmation in isolated test persistence, save the review, verify the immutable scoped record and inspect a later authorized forward observation. Open the same flow at mobile width and verify alert rendering and deduplication. Record the candidate revision, evidence times, roles and outcomes. A supported WAIT or abstention satisfies the decision check when essential evidence is missing.

### Coordinated Owner decisions and operations checkpoint

- Started from qualified `3eed3ed2cb4a65e52b53a82d9bec3b937db10a9e`. A scoped decision uses every required AAPL, MSFT and VTI mark within the bounded portfolio. Acquisition shares one request per symbol in a scan, with a three-quote limit. Missing or incompatible marks withhold sizing. Save Review reconstructs and fingerprints each mark, the allocation policy and the Owner snapshot. The earliest target, companion or account deadline withdraws terms. The reviewed-thesis full-holding exit continues to use its explicit issuer and quote evidence and performs no portfolio allocation calculation. The existing cash, issuer concentration and fractional sizing limits are preserved. Watch alternatives share the same reported capital independently.
- Dashboard comparison uses only compatible approved operating-company profiles, SEC-backed full annual US GAAP periods ending within 120 days, matched units and current approved valuation models. Disclosures preserve source links and company attribution. Ranked candidates retain identity, liquidity, valuation, thesis and portfolio gates. The portfolio view shows direct concentration, a cash-based tranche ceiling and the disclosed portion of VTI overlap. It adds no issuer-specific models or acquisition breadth.
- Daily Owner enrollment and withdrawal use the existing authenticated holding-monitor API and require an authorized scope and explicit enrollment confirmation. The worker claims at most three durable schedules atomically per run, reclaims expired leases, rechecks Owner authority and consent, and requires provider-capacity reservation before evidence acquisition. It uses the existing in-app notification and deduplication path. The default handler and worker have scheduling disabled.
- Manual forward observations can retain split-adjusted price return, cash-inclusive total return and an optional proportional execution-cost scenario. The server requires a complete issuer-bound unadjusted-price corporate-action ledger, timestamped evidence available at the observation, and aligned benchmark evidence before comparing total returns. Cash distributions are held in cash. No authorized corporate-action adapter is configured. Previous stored price movements remain available and have no inferred adjustments.
- Focused qualification passed 120 tests in 12 suites. The integration suites exercised AAPL and VTI evaluation and Save Review against both companion marks, stale evidence, scheduled consent and delivery, and corporate-action handling. A separate offline fixture run verified MSFT evaluation and Human Save Review against AAPL and VTI, including the earlier AAPL expiry and both marks in the saved evidence. This does not establish live quote, browser or persistence behavior.
- The grouped `npm run ci:verify` passed configuration, API control inventory, full tests, lint, production build and performance budget. Migration safety, sensitive-material and artifact checks passed. Lint reported 23 warnings within the established 26-warning baseline. The qualified revision is the commit introducing this checkpoint.

### Exact activation dependencies

- **AI research** requires an Owner-approved, expiring approval reference for the organization, user, provider and pinned model, with output, timeout, daily and monthly request limits. Wire the approved structured-output adapter into `createAtlasAiChatHandler({ investmentResearchActivation })` and use the scoped atomic reservation on existing persistence. Provision provider credentials or an approved CPU-host adapter in secure configuration. The adapter must enforce the output token limit. Qualify grounding, metered usage, latency and failure behavior before activation. The default handler has no runtime.
- **Scheduled monitoring** requires separately approved private invocation of `createLongTermHoldingMonitoringWorker`, durable persistence, Owner enrollment, current tenant and role resolution and a shared provider-budget reservation across workers. The reservation must account for upstream calls made by provider adapters. Keep the worker disabled until those controls and actual scoped in-app delivery are verified. No cron or external delivery is enabled.
- **Cash-inclusive performance** requires an approved bounded `corporateActionEvidenceReader` for both observed security and benchmark, plus documented cost assumptions if the optional net scenario is enabled. Verify provider coverage and action timing with known splits and distributions. Preserve price-only attribution while these inputs are unavailable.
- **Authenticated release acceptance** requires an authorized candidate host, signed Owner session, SEC identification, identity-bound quote access and isolated test persistence. This shell has no configured candidate Identity or identity-capable quote access and no candidate listener on its standard development ports. Live work and separately authorized production deployment remain pending.

### Research freshness cutoff checkpoint

- Started from `d432be657a5b35f6087407e43b898b97089e39c8`. The existing SEC packet freshness window now supplies an inclusive UTC deadline. The existing VTI fee and holdings windows supply their earliest permitted deadline. These dates are derived from the same thresholds used to classify the evidence.
- Decision terms and immutable Save Review use the earliest target quote, companion quote, account snapshot or research deadline. Tests cover a cached SEC packet aging out before evaluation, a VTI offer aging out while its quote is current, and a Save Review crossing the research deadline during benchmark lookup. The Dashboard withdraws dated VTI look-through at its own holdings deadline while retaining values supported by current direct marks.
- Candidate preflight found no configured identity or quote access in the development process or standard worktree environment files, and no listener on the candidate development ports. The Owner supplied the production URL. Its public page returned HTTP 200 with a different entry bundle from the local artifact and exposed no public commit reference. Authenticated candidate acceptance and its isolated Save Review remain pending. The source changes require no activation or deployment.
- The broader focused run passed 117 tests across 12 suites. After the final deadline check, all 41 targeted regression tests passed. Full `npm run ci:verify` passed configuration, API controls, the full suite, lint, production build, performance, migration safety and sensitive-material checks. Lint reported 23 warnings within baseline. The local revision is the commit introducing this checkpoint.

### Existing-site release preparation

- Read-only Netlify project metadata verified that the live site publishes from `main` at `0e84514a98c7396385d26c1932e6bd004d323d36`. GitHub's remote `main` points to the same revision. The qualified application candidate remains `c67495bdd46b4513169b671d576f77d657878756`, 56 commits ahead with no divergent commits. Its development branch is local. The candidate changes no migrations, dependencies or Netlify project configuration relative to the live revision.
- The seven ready Deploy Previews returned by Netlify contain no matching candidate. The newest ready preview is from August 13, 2026 and served its public entry response without a hosting-level sign-in challenge. Site-scoped Netlify metadata lists the database setting for production only, Twelve Data for all contexts and no project-level SEC User-Agent setting. These observations establish neither preview protection nor isolated Save Review storage.
- The five tracked paths changed in the protected original checkout do not overlap the 111 paths in the candidate release delta. The release is scoped to the qualified Git revision. Original local and untracked files stay intact.
- The next release gate is authorization to set up a private preview on the same Netlify project, then provision or identify an approved isolated test database for Save Review and verify preview-only protection. GitHub reports the repository is public. Obtain separate authorization before transferring the local candidate to a public Git ref, incurring cost, or publishing to production. Preserve the verified live revision as the rollback target. Reuse the existing live URL after authenticated acceptance and release approval.

### Isolated local Save Review acceptance

- The Owner authorized a private preview and isolated test storage under the existing spending and release limits. Netlify project and team-scoped configuration showed a production-only database setting and no preview database. The existing live release and project settings were left untouched.
- Created the dedicated local PostgreSQL database `atlas_investment_acceptance` from an empty template and initialized it through the existing repository. Initialization applied 80 migrations and created 176 tables. No application records were copied from any existing database.
- Application candidate `c67495bdd46b4513169b671d576f77d657878756` passed 32 focused tests across recommendation records, investment account context, identity authorization, and organization access. A separate local run exercised the same Save Review handler with the real PostgreSQL persistence and tenant membership repositories, cryptographic CSRF validation, and signed synthetic Identity and financial evidence. It denied missing and invalid sessions, cross-organization access, missing CSRF, missing confirmation, and stale review fingerprints before writing. One explicitly confirmed synthetic review persisted and was visible on reload. Replaying it returned the same record. Live broker execution remained `NEVER`.
- Bounded launches with the repository and workstation Netlify Dev installations did not serve the candidate. Serving the qualified build through its existing Vite preview command reached `/research/AAPL` in the browser and showed the expected invite-only sign-in screen. The deployed Atlas Identity settings endpoint responded, but Netlify documents that real Identity flows require a deploy preview. A signed-in Owner walkthrough and live-data acceptance remain pending. The fixture used in-process Identity responses and did not create a production account or an authentication bypass. The protected checkout still has its original HEAD and five tracked changes and 65 untracked entries. [Netlify Identity guidance](https://github.com/netlify/context-and-tools/blob/main/skills/netlify-identity/SKILL.md)

### Private hosted acceptance provisioning

- The signed-in Netlify dashboard showed 976.2 remaining included Personal plan credits and disabled automatic recharge. Created the separate, empty `atlas-market-owner-acceptance` project and confirmed both visibility settings are Private. Enabled its separate Identity service and verified invite-only registration. The existing team defaults and live Atlas project configuration were left untouched.
- Provisioned one standalone database for the test project. Verified that it contains no Atlas application schema and that the managed database connection, including an explicit request for the owner connection, lacks permission to create a schema or tables. Atlas's existing initialization returned PostgreSQL `42501`. Netlify documents managed deployment migrations for that path, while this candidate uses its existing PostgreSQL migration runner. No candidate files, secrets, or production records were uploaded to the test project. [Netlify database guidance](https://www.netlify.com/knowledge-base/how-to-add-a-postgres-database-to-a-netlify-app/)
- Application candidate `c67495bdd46b4513169b671d576f77d657878756` remains qualified locally. Hosted acceptance can resume when the private project has a compatible, initialized PostgreSQL database containing test data only. No signed-in browser walkthrough or current live quotes were verified during this checkpoint.

### Private test deployment attempt

- After further Owner authorization, stored the isolated database credentials as a Netlify secret on the private test project. Verified `LIVE_BROKER_EXECUTION=NEVER` there. Packaged the existing 80 Atlas migrations using Netlify's migration packager for that test deployment. The package contains no production records or new application behavior.
- The Netlify CLI generated all 289 function archives before its wait expired. Resumed the original test deployment with the verified archives and the qualified frontend. The upload client reported completion. Netlify's deployment API continued to report `uploading` with no published deployment after the bounded wait. The private site returned HTTP 404. Managed migration application and signed Owner acceptance remain unverified.
- Preserve the existing private test project and pending deployment. Check that deployment's state before any additional upload. Continue authentication and storage acceptance only after Netlify publishes that deployment within the private test project. The live Atlas site and protected original checkout were untouched.
- A later check of deployment `6b116436b47b07e7c19716ea` found no pending static files and 258 function bundles still listed as required. Replayed one exact SHA-256-matched recommendation function archive against that deployment. Netlify returned HTTP 200, left that hash on the required list, and did not advance the deployment timestamp. No second deployment was created. The deployment log could not be opened with the available browser. The live site was again verified at `0e84514a98c7396385d26c1932e6bd004d323d36`.

### Owner walkthrough preparation

Netlify acknowledged the private support request for deployment `6b116436b47b07e7c19716ea`. Its email accurately identifies the upload issue and asks the Owner to reply before an agent is assigned. The test site still had no published deployment when the staging settings were checked.

Enter the following synthetic inputs only after confirming the private test URL, the candidate revision, and the isolated database. Use the walkthrough date for both snapshots. Costs and balances are fabricated for acceptance, with no Fidelity or market-data claims. The existing normalizer accepted both examples and kept their account IDs distinct.

| Test workspace | Cash | Total contributions | Holdings and sample average cost | Additional input |
| --- | ---: | ---: | --- | --- |
| Long-term Roth IRA | $120 | $300 | AAPL 0.25 at $180, MSFT 0.20 at $360, VTI 0.20 at $315 | VTI target 50%. AAPL, MSFT, and VTI are synthetic fractional-planning inputs in this isolated test. |
| Swing Fidelity Individual | $100 | $120 | SOUN 2 at $10 | Leave fractional-planning and VTI target inputs absent. |

1. Verify unauthorized visitors cannot reach the private candidate. Complete normal Atlas Owner sign-in and confirm the test database schema is initialized. On `/portfolio`, review and confirm each sample snapshot. Switch between the Long-term and Swing workspaces and verify the two cash balances, holdings, and contribution totals remain distinct from each other and from the paper ledger.
2. On `/dashboard`, review opportunity screening and open `/research/AAPL`. Check issuer identity, filing provenance and periods, and valuation assumptions and scenarios. Evaluate the marked Roth portfolio when the data qualifies. Match allocation and sizing to the current AAPL, MSFT, and VTI marks, the $120 test cash balance, and the earliest evidence deadline. Proposed prices, amounts, and shares should only be visible when eligible.
3. With an already rendered decision, let the earliest required evidence expire without refreshing. Confirm actionable terms and recommendation Save Review are withdrawn, then evaluate once more within the approved provider budget. In the swing workspace and `/scanner`, verify technical decisions and Qualified Trade Plans stay in their separate paper-only workflow.
4. When a review is eligible and the evidence is current, have the Owner confirm one recommendation Save Review. Reload and verify the same stored review in its account. If the supported decision abstains or evidence is incomplete, record that outcome and leave the review unsaved. Check the decision path at 1440 and 390 CSS pixels. The recommendation, rationale and risks, missing-data feedback, and confirmation controls should remain readable and usable.

The private project has the isolated database secret, TLS enforcement, Netlify Identity mode, and the live-execution setting. Signed Identity and migration application require hosted verification. The staging project has no `SEC_USER_AGENT`, `TWELVEDATA_API_KEY`, or `FINNHUB_API_KEY` configured. Before live checks, provide the approved SEC identification and an authorized, issuer-identifying quote provider through secure staging configuration. Keep quotes and financial-data verification within the existing allowances. No provider calls or test-data writes were made during this preparation.

### Forward recommendation history evidence

- The recommendation summary and its detailed forward history now use the same verified observations. Both recalculate price moves from the immutable decision-time and later marks. Cross-record, cross-account, incompatible, conflicting, and duplicate observations are excluded from the displayed list. Missing benchmarks remain explicit.
- The history recalculates saved split-adjusted and cash-inclusive figures from their dated corporate-action evidence. Missing or ineligible corporate-action evidence leaves the accepted price history available. A duplicate quote cannot supply an adjusted return. The change uses existing stored records and adds no provider calls, writes, or permissions.
- Focused qualification passed 32 tests across four suites, including mounted Research coverage for inconsistent saved percentages and a foreign-account row. Targeted lint and an isolated production build passed. This is a local follow-up to the application candidate already pinned for the private preview. Hosted Owner acceptance remains pending.

### Roth IRA downside scenarios

- The long-term Dashboard now shows hypothetical 10%, 20%, and 30% declines across all marked holdings with reported cash held steady. Each scenario shows account-level loss and resulting value. Each fund is marked once at its own price. The calculation makes no assumptions about correlations or undisclosed fund holdings.
- The scenarios use the existing Owner snapshot and existing identity-verified prices. Missing cash, incomplete or expired holding prices, or a stale snapshot prevent the scenarios from being shown. No new data requests, account writes, recommendations, or execution paths were added.
- The model, authenticated discovery contract, and Dashboard passed 22 focused tests across three suites. Targeted lint and a production build in a separate local output folder passed. This checkpoint is local and independent of the private test deployment already pending with Netlify.

### Dashboard research screening continuity

- The Dashboard retains screened securities across the existing two-security batches and counts each symbol once. It shows coverage and how many candidates qualified for research at screening time. A paused SEC batch or a failed page leaves the earlier results visible. Research screening remains separate from the qualified recommendation evaluation.
- Screening and evaluation share an in-flight guard in the existing Dashboard workflow. Rapid duplicate clicks cannot start concurrent provider work. The server's registered universe and batch size are preserved. No background requests, new providers, or new ranking rules were added.
- The screening engine, authenticated API, and mounted Dashboard passed 24 focused tests across three suites. Targeted lint and a production build in separate local output passed. The private preview remains on the earlier application candidate.

### Dashboard recommendation expiry

- Company opportunities, VTI allocation, and existing holding reviews switch to **Review needs refresh** when their required evidence expires or lacks a valid deadline. The Dashboard withdraws the previous action, price, amount, shares, calculation, and proposed terms and retains Research access. The result counts describe qualification at the time of the scan.
- Mounted regressions cover three independent review deadlines, including a VTI companion position expiring before its own quote and a holding review expiring before its displayed quote. Expiry updates the open Dashboard without acquiring data or changing decision policy or the Human Save Review checks.
- The Dashboard, discovery, research screening and recommendation-record suites passed all 36 focused tests. The existing CI verifier passed across this checkpoint and the recent local improvements. The full run passed 2,403 tests in 313 files with one skipped. API inventory, lint, production build, performance budget, migration safety, sensitive scan and artifact checks passed. Lint reported 23 warnings within the baseline of 26. The verifier used a separate build directory to preserve the existing preview artifact.
- The checkpoint is the commit introducing this entry. The private preview remains pinned to `c67495bdd46b4513169b671d576f77d657878756`. Authenticated hosted acceptance remains open while Netlify support investigates deployment `6b116436b47b07e7c19716ea`.

### Forward evaluation of saved WAIT reviews

- Research compares a hypothetical purchase at the saved WAIT quote with holding the same starting capital as cash at 0% interest. It uses the latest verified observation for that review and shows purchase return minus cash return in percentage points. The scenario excludes taxes and execution costs. Verified split and distribution evidence supports cash-inclusive return. Otherwise the display explicitly identifies the price-only comparison and its exclusions.
- The calculation uses the immutable decision action and the existing account-scoped observation filter. It cannot use conflicting marks, another review's observations, or an observation's claimed action to produce a WAIT comparison. No new data requests, writes, or decision permissions were added. A single comparison does not establish strategy reliability.
- All 33 focused tests passed across four suites covering benchmark calculation, the authenticated records API, mounted Research, and mobile Research. Targeted lint, an isolated production build and the performance budget passed. The checkpoint is the commit introducing this entry. It is a local follow-up to the pinned private-preview candidate.

## Next bounded actions

1. Run authenticated candidate acceptance on Dashboard, Research, and Portfolio. Verify all three marked positions, the earliest deadline, explicit abstention for unsupported holdings and a human-confirmed review. Verify one scheduled job and one later manual observation in isolated test persistence when approved.
2. Qualify the approved AI runtime and corporate-action reader separately before enabling either. Reconcile a known split and cash distribution, and verify model source grounding and usage caps.
3. Extend issuer and sector coverage only from compatible evidence and approved methods. Track abstentions and swing performance with adequate observations before making strategy claims. Review release authorization after candidate acceptance.
