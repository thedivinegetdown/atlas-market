# Atlas Market desktop research

## Start and sign in

1. In File Explorer, open the Atlas development worktree and double-click **Start Atlas Desktop.cmd** in `scripts/atlas-desktop`.
2. Wait for Atlas to open [local Research](http://localhost:54429/). Use the existing invited Atlas **Owner** account in the normal sign-in form.
3. Choose a company, open **AI research review**, and select **Review filing and financial evidence**. Use **Compare companies** for the retained semiconductor evidence or the **Apple and Alphabet** comparison below it.
4. Review the supporting thesis, downside, model assumptions, and linked filing periods. A displayed conditional margin-of-safety reference is based on model assumptions and does not establish an attractive current price.
5. Sign out when finished. Press **Ctrl+C** in the launcher window to stop its desktop server, dedicated CPU model and disposable database. The approval also expires at the time printed by the server, within 30 minutes.

The launcher uses this machine's existing PowerShell 7, Node.js, PostgreSQL 17, Atlas dependencies, and installed Qwen3-VL 4B Instruct. It verifies and stages a CPU-only copy of the approved model on first launch. The staged copy is reused on later launches, and each launch checks the approved catalog digest. The existing shared Ollama service can stay open.

The isolated Atlas PostgreSQL cluster must be present at `.netlify/valuation-expansion-research-pg/data` with its existing `atlas_research_test` role and usage ledger. Atlas starts it only on loopback port 26924. The model and desktop use loopback ports 11583 and 54429. The launcher refuses to start when these ports are in use or when the host lacks resource headroom.

## Research and access boundaries

This workflow evaluates the retained public SEC packets for Apple, Applied Materials, Texas Instruments, and Alphabet. The data keeps its original evaluation and fiscal periods. Current prices, personalized suitability, and position sizes require separately qualified evidence. The desktop server exposes only sign-in, session protection, retained research, and the existing dossier gateway.

Sign-in uses the existing Atlas Netlify Identity service. The desktop server forwards the permitted sign-in and session calls to that fixed provider over HTTPS, verifies the Owner role, and binds the session to one Owner. The launcher does not save passwords. It retains local usage counters and validated research observations. Model requests require the usual CSRF protection, tenant scope, valid model identity, and an expiring approval. Atlas allows one request at a time, up to eight per launch, with a 60-second request limit and a 600-token output limit.

The launcher uses four CPU threads and monitors the host-wide Windows CPU counter. It stops its own services if sustained CPU use reaches 90% or available RAM falls below 10 GiB. No production database, market or SEC acquisition, brokerage connection, or execution endpoint is available in this mode. LIVE_BROKER_EXECUTION=NEVER.
