## v29.1 — outcome recovery and chart indicators

- The separate 5- and 15-minute test cohorts remain anchored at December 27, 2026, 2 AM Eastern. Its verified prediction/lock totals are persisted separately from lifetime totals, migrated from retained history without erasing learning, and do not decline as old history is pruned.
- After contract close, recheck the matching provider result even if the initial Gamma response lacks the final price. Accept exact completed prices or an explicitly resolved, closed binary winner; live prices/odds and manual targets never score. Recovery retries retained, previously expired verified calls for up to 24 hours after their close; never backdate a call or count a result twice. Already expired learning observations are not resurrected.
- Each horizon’s outcome card exposes active and awaiting-settlement rounds, delayed retries, the last verified outcome and all retained verified totals. Counters remain browser-local; a closed browser cannot record new predictions, and these are directional accuracy figures, not trading profitability.
- Display-only chart indicators share the real one-minute spot candles: EMA 9/21, 30-candle linear regression, optional 30-candle support/resistance, RSI 14 and MACD histogram. Gaps reset indicator warm-up. Overlay toggles do not alter model weights, predictions, or lock policy.

# BTC Adaptive Predictor

## v28 — frame-scheduled display and leaner feature extraction

- Preserve the synchronous prediction on every accepted BTC trade and the same 5m/15m model calculations, 71% lock threshold, verified-target requirements and learning storage keys. The foreground dashboard coalesces presentation to the latest forecast on an animation frame, targeting approximately 33 ms between updates; an idle 100 ms timer checks freshness and updates the countdown. Quote-only recalculation is coalesced for 16 ms rather than 50 ms. Background browser throttling, feed delivery and rendering can exceed those targets.
- Reduce temporary allocations in shared indicator and adaptive feature computation; retain numeric summation order and reject missing candle slots. All market and learning validation rules stay unchanged.
- Dashboard status separates rolling calculation p95, local calculation-completion-to-DOM-update p95 (latest results only, not browser paint) and approximate external feed delay. Use the regression tests and local replay benchmark to validate results, not live accuracy guarantees.

## v27 — direct predictions, gap repair and verified cumulative outcomes

- Compute the prediction on each accepted BTC tick directly, eliminating the per-tick worker clone/response and stale-result race. The shared indicator and adaptive feature calculations remain intact. Display readings and live contract quotes target a 75 ms foreground cadence; the chart targets 100 ms when dirty. The visible card is retained between ordinary ticks. Browser timers, feed delivery and mobile suspension vary.
- The model uses the exact 60 real consecutive one-minute candles ending at the accepted exchange tick. A newer REST candle does not invalidate an otherwise complete window. Missing minutes prompt targeted history repair at bounded retry intervals, then allow a fresh, complete Kraken window as a fallback. Coinbase remains preferred and is restored only after its history is verified complete. No missing market price or candle is fabricated. The dashboard shows the number of missing minutes if computation must pause.
- The visible order-book price can update independently from BTC. Training features use only timestamp-validated books no more than five seconds old; order depth is reconstructed from valid size deltas to a real snapshot, never inferred from top-of-book messages, and expires after three seconds. Quotes beyond the learning freshness gate may still be displayed with their age.
- The 71% first-eligible verified Polymarket lock remains unchanged in threshold. A user-entered price is not a verified signal; existing pre-verification calls are archived as invalidated, and a matching official target enables a fresh call rather than retroactively validating the old call. No new lock or learning observation is taken from an earlier receipt before verification.
- The browser maintains separate cumulative verified prediction and lock totals, initialized once from the retained verified history. Pruning the recent mixed-horizon history no longer removes verified counts. Earlier pruned records cannot be reconstructed. Existing learning keys, prior results and calibration gates are preserved; the 5-minute context is still internal. The optional server's research cohort remains independent, with settlement requests scheduled concurrently and current candles checked for continuity.
- Regression tests: `npm test` (v26 plus v27 mocked feed, storage, lock, gap repair, render, incremental-book and background-research checks). The small v27 dashboard status reports local calculation p95 and an approximate exchange-to-browser reading; these are distinct, clock-dependent measures. Faster code does not prove predictive accuracy. The predictor does not place orders or deploy the optional paid research service.

## Deploy the always-on server to Render

The included `render.yaml` is an optional deployment Blueprint, not an active deployment. It provisions a separate Node web service with one paid instance and a persistent 1 GB disk. Import it only after approving all hosting charges. The GitHub Pages frontend and the separate trader service are unchanged.

1. In Render, import the Blueprint from this repo's `main` branch. Review its cost and service name before applying it. The Blueprint enables independent background research, mounts `/var/data`, and generates a secret dashboard token. It does not include market-data credentials.
2. After deployment, visit the assigned HTTPS service URL followed by `/health`. `research.enabled` and `recentHeartbeat` should be true. `collecting` becomes true when a recent real research checkpoint exists; an initial waiting period or missing market data is normal. A successful HTTP response alone does not prove market data is available.
3. Open the GitHub Pages predictor, expand Optional private data backend, enter the service HTTPS URL and the private generated dashboard token from the Render service environment page, then Connect. Do not include the token in a URL or commit it.
4. To enable the matching Chainlink 60-second BTC/USD TWAP stream, privately configure these four environment variables on the service: `CHAINLINK_API_KEY` (the Data Streams Username per PolyBolt docs), `POLY_CLOB_API_KEY`, `POLY_CLOB_API_SECRET`, and `POLY_CLOB_API_PASSPHRASE`. Obtain legitimate data access first, review provider fees and licensing, and never put wallet private keys or seed phrases in the server. Redeploy, then confirm `chainlink.configured` and `chainlink.live` in `/health`.
5. Research checkpoints persist to the mounted disk, even during service restarts. The backend uses an independent shadow-model cohort; the browser's pre-existing outcome counters and learning history stay local and separate. The service records independent 15-minute forecasts and verified outcomes. Browser-close operation requires the paid always-on service to actually be running; free hosting cannot guarantee it.

No market orders are submitted by this service. Credentials, persistent disk data, and authenticated feed values are not part of the public project.


## 15-minute research engine upgrade (v26)

The user-facing outcome counters, chart, AI reading, and first eligible 71% lock remain on the 15-minute dashboard. Five-minute data still provides internal context. This is a research predictor, not an order-execution service.

- The prediction worker performs pure feature generation, coalesces queued high-rate ticks, and falls back to the current main-thread computation if the worker is unavailable, late, or its snapshot is stale. Cached closed-candle EMA prefixes retain exactly the same calculations. The display refreshes at 250 ms and no longer builds the removed diagnostic tables on every render. The small calc p95 label reports measured model computation durations, not full network latency.
- Timestamp-checked Kraken and Binance US USD-trade streams supplement Coinbase where reachable; REST trades are fallback only. Public Polymarket order-book snapshots provide book depth, usable only while fresh. Market midpoint, trend, momentum, reversal, target gap, cross-exchange basis, book imbalance, volume, and authenticated benchmark are independent shadow candidates. No claim is made that every source is reachable or that more inputs improve accuracy.
- The v26 challenger and calibration record at most one prediction per each of three phases of a verified 15-minute round. Predictions are frozen before settlement. Official outcomes are matched by market ID, target, and verified opening reference. Distinct historical rounds, both directions, Brier-score improvement, and non-degraded directional hit rate are required before a challenger or calibrator may influence live signals (minimum 80 evaluation rounds in a phase, plus 35 prior selected-probability observations within its bin for calibration). These are minimum evidence gates, not guarantees or proof of profitability. Until a gate passes, the 71% lock uses the clearly labeled existing uncalibrated estimate. Keep historical opening forecast correctness and lock correctness separate. All browser state is retained locally.
- The optional private backend may connect to the authenticated Chainlink 60-second BTC/USD TWAP stream documented at https://docs.polymarket.com/market-data/realtime-data. Only a matching Gamma market resolution source activates it as a model feature; never infer settlement from a spot feed. Set the CLOB credentials and Chainlink API key in the hosting provider's private environment settings, not GitHub, browser JavaScript, or chat. Access/entitlement is required. Public market-page benchmark remains labeled separately if available. The backend does not execute trades.
- For independent always-on shadow research, deploy the existing Node server with ENABLE_BACKGROUND_RESEARCH=true, a private DASHBOARD_TOKEN, and RESEARCH_DATA_DIR pointing to an attached **persistent** private disk. The service collects its own target/spot snapshots and verified outcomes regardless of browser activity. Its results are separate from browser model training, to avoid mixing incompatible forecast cohorts; a connected browser shows the server's research-round count when available. Server collection is a 5-second polling research process, not a high-frequency signal execution system; hosting and network availability determine uptime. It saves completed research state atomically on disk. If the server is not deployed, collection is browser-only.
- Open the small Optional private data backend section at the bottom of the dashboard to connect an HTTPS server using its private token. No secret is saved to the repository. Access is not automatically configured.
- Test: `node --test forecast-quality.test.js` verifies causality, duplicate protection, exclusion of mismatched outcomes, validation gates, stale inputs, worker split, and exact EMA calculation. Live feed credentials, provider latencies, and future real-world predictive accuracy must be validated separately.


Mobile-friendly research dashboard with 5-minute and 15-minute clock-aligned BTC/USD forecasts, fixed price-to-beat target lines, a responsive one-minute candlestick chart, Eastern clock, separate learning models, pattern tracking and persistent correct/incorrect/neutral/expired results.

## Open the website on your phone

In GitHub, open Settings → Pages and choose Deploy from a branch → main → / (root) → Save if Pages is not already enabled. Then open https://hambone97.github.io/btc15retry/ in Safari after deployment. The BTC dashboard attempts the public Coinbase BTC/USD WebSocket and candle/ticker REST API directly, with Kraken REST as fallback. If those feeds are unavailable or blocked, the UI says so. The original dashboard is preserved at legacy-index.html.

## Optional market feeds

GitHub Pages cannot run Node.js. Deploy this repository to a Node.js 20+ hosting service (start command: npm start, install command: npm install). It can serve the dashboard itself or connect to the GitHub Pages frontend. Test the backend using /health. Put configuration from .env.example into the host's private environment variable settings. Never upload real keys to GitHub. Set a long random DASHBOARD_TOKEN when enabling optional feeds; paste it privately in the dashboard connection form along with the backend HTTPS URL. No exchange credentials are needed in the browser.

- Kalshi: configure a verified active BTC **YES = UP** market ticker, UTC expiry timestamp, API key ID and private key file path. The server signs the WebSocket handshake and uses the YES bid/ask midpoint. A single configured contract expires; update the ticker and expiry as new contracts open.
- Polymarket: configure the verified BTC **UP** outcome token ID and UTC expiry timestamp. Public market WebSocket; no trading credentials. Rotate the token and expiry as contracts change.
- SPY: configure Alpaca market-data credentials, with IEX (limited exchange data) or entitled consolidated SIP access. No direct NYSE feed. It uses a roughly five-minute rolling SPY return, after enough trades arrive.
- Binance: optional BTC/USDT comparison stream. It may be unavailable depending on region. It is not mixed with USD candles.
- Only fresh quotes with valid timestamps, active contracts and acceptable spreads contribute. Contract prices reflect specific strikes/expiry rules, not a literal rolling BTC direction probability. Ensure any data subscription permits your intended use; do not distribute licensed feeds publicly.

## Official prediction-market targets (version 11)

The main chart no longer uses the Coinbase or Kraken close as a contract price to beat. Requests roll automatically at the clock-aligned boundaries:
- **Polymarket 5m and 15m:** look up the exact BTC Up/Down event slug at the public Gamma event-by-slug endpoint, and use its published `eventMetadata.priceToBeat` (or snake-case representation) when provided. Independently request the market page’s exact-window crypto price endpoint as a fallback for the published opening price. Canonical Gamma metadata takes priority if both return conflicting values. The market's rule uses the Chainlink benchmark, not a spot trade. Its reported `finalPrice` after expiry is compared with that same provider target (equal resolves UP under the cited BTC Up/Down rules).
- **Kalshi 15m:** query the public KXBTC15M market series for the exact close timestamp, and use its published non-provisional `floor_strike` when available. Score using the settled market's Yes/No result, not a spot close. No Kalshi 5m contract is fabricated.

The browser tries the public APIs directly. Provider publication delay, access restrictions, CORS, and unavailable or changed API fields can prevent automatic retrieval; there is no hardcoded dollar offset, guessed official price, stale previous-window opening reuse, or fallback to a spot candle. If a prior Polymarket contract explicitly reports its official closing value at the exact current opening boundary and both event records identify the same BTC Chainlink benchmark, show that close only as a provisional reference; it does not create an official round, score or lock. The included Node backend can fetch the same restricted-to-known-contract public endpoints over its existing authenticated WebSocket if direct browser requests are blocked. It must actually be deployed separately from GitHub Pages, which cannot execute Node. No trading credentials or new paid providers are required by this code; a live official underlying-price feed may require a separate entitlement. Individual provider responses are applied independently. Missing active targets are retried on separate schedules (about every three seconds); verified targets and contract metadata are checked about every five seconds, and new rounds are checked immediately. The page also refreshes on reconnect or when returning to the tab. The market page endpoint is not a guaranteed public integration and may change or restrict cross-origin requests.

If the provider has not published an accessible target, users may enter its displayed price for the selected currently active contract. It is explicitly labeled **user-entered/unverified**, clears for the next round, never replaces a verified settlement target, and never counts as an official result without matching provider data. If the provider's precise target differs, archive the old calls as invalidated, not correct or incorrect. When a verified target is available, the correction field instead changes only the graph guide for that round; Clear correction restores the automatic guide, and the correction expires at the next round. Official forecasts and scoring are unaffected.

The three contract cards use the existing technical model plus a bounded spot-to-target proxy (70% existing model score, 30% normalized spot gap). The live BTC graph is still spot price data, not Chainlink or the CF Benchmarks underlying; lock and flip rules operate on that proxy and are not calibrated probabilities or settlement guarantees. Record the first qualifying live contract direction with its real issue time, even if the target is only published mid-round; do not issue a new contract prediction in the last ten seconds or after expiry. Locks and flip alerts remain independent across contracts, with results from the corresponding market only. If the official outcome is unavailable, keep pending for up to four hours, then expire. Keep separate contract result counters so the existing spot model does not double-learn the same interval. Prior spot learning, history, clocks and controls remain available separately below the new contract cards.

Sources: [Polymarket events API](https://docs.polymarket.com/api-reference/events/get-event-by-slug), [Polymarket BTC market rules](https://polymarket.com/event/btc-updown-5m-1798086000), [Kalshi market API](https://docs.kalshi.com/api-reference/market/get-markets), [Kalshi crypto benchmarks](https://help.kalshi.com/en/articles/13823838-crypto-markets). A live five-minute market page price response was inspected during this upgrade. Availability and cross-origin access for all three targets are not guaranteed; automated tests use mocked records.

## Independent live contract odds and price synchronization (version 11)

Each active round can show its own UP/DOWN contract quotes without waiting for the official target. Polymarket outcome snapshots identify the exact UP/DOWN token IDs; the dashboard subscribes to its public market WebSocket and independently checks the CLOB order books roughly every four seconds. Kalshi tries the exact Eastern close-time ticker and matching market-list endpoints, with each result validated against the round's close. Public Kalshi quotes are refreshed with its market metadata. Read-only order-book snapshots/stream updates display midpoint and available bid/ask values in cents; Gamma outcome prices are labeled snapshots. Each quote has an age, and stale or expired quotes are removed. New public quotes are display-only to preserve the existing prediction model and lock criteria; optional configured model feeds must match the exact active contract and horizon. A current spot price in USD is shown in every prediction card, independent of the fixed target and quoted odds. The provider benchmark is displayed only when actually returned with a fresh timestamp. A Chainlink or CF Benchmarks reference is never inferred from Coinbase/Kraken prices.

Requests use separate retry schedules and a stalled Coinbase socket reconnects. The ticker no longer waits for a successful candle-history request before updating the live price. If a provider's public endpoint denies cross-origin access or publishes targets late, GitHub Pages cannot fix that with client-side code alone. Deploy the included Node backend using a compatible HTTPS host and enter its URL/token in Connections & controls (do not upload keys). It uses the same exact-contract source validation on the server. This version does not claim a guaranteed official price or live order book when the actual provider feed is missing.

## Background music

Tap **Play music** to start the five-hour rotating playlist: five original classical-style instrumental pieces (piano, cello, strings and harp), repeated in a varied fixed sequence totaling five hours of scheduled playback. The cycle repeats automatically. Individual pieces recur; this is not five hours of unique music. Pause or adjust volume independently of market data. Volume and playlist position are remembered on this device; playback resumes on the next tap. Music is served from the site, not a third-party streaming service. Browser restrictions or background suspension can interrupt media playback.

## Learning and timing

Incoming trades are processed as received. A 50ms foreground chart redraw interval and 500ms visual refresh are targets, not guarantees or data update frequencies. Historical candles are loaded initially and repaired roughly once a minute; fallback price polling runs every five seconds. True 100µs exchange-to-browser latency cannot be guaranteed. Displayed latency is clock-dependent; local processing timing is not end-to-end latency.

The original **spot research** forecasts lock on fixed Eastern Time boundaries (5m at :00/:05/:10/... and 15m at :00/:15/:30/:45). At 3:30 ET, the closing price of the 3:29 one-minute candle becomes the shared price to beat for the new 5m and 15m rounds. The 5m target resets at 3:35; the 15m target stays fixed through 3:45. At settlement, the exact preceding one-minute candle close is compared with the locked entry (above or below; exact ties neutral). Only confirmed historical REST candles requested after their minute has closed can establish reference/settlement prices, and they must be from the same venue. A boundary-triggered refresh and five-second retry obtain the data; no new forecast is backdated if it cannot be issued within 20 seconds. In that case the historical reference may be shown, but that round is not scored. Missing closing data is recovered from available same-venue historical candles for up to four hours; otherwise the forecast expires. This is an exchange-specific reference price, not a guaranteed Kalshi or Polymarket settlement value.

The opening direction forecast is based on the sign of the opening model score (UP or DOWN except exact zero). The existing threshold-based BUY UP/BUY DOWN/HOLD indicator remains separate, so weak forecasts can still show HOLD. Live indicator readings continue to update without changing the locked round. The chart now displays official market guides described above; the spot research reference remains in its own cards. Targets and predictions persist across reloads. The reference is also pinned when the page first joins an in-progress round; no opening prediction is fabricated for a late join.

### High-agreement locks and flip alerts

A **high-agreement lock** is distinct from the immutable opening forecast. Once per round, on fresh BTC trades from that round's venue, it locks UP or DOWN when the absolute weighted model score is at least 80%, at least three of EMA/RSI/MACD/momentum vote that way, and the BTC price is on the predicted side of the fixed target by a buffer. The buffer is the larger of 0.01% of the target or half the mean absolute one-minute close change over the last 15 intervals scaled by the square root of remaining round minutes (minimum one minute). Confirmation needs at least three distinct trade observations spanning at least two seconds of both exchange and receipt time, without a gap over seven seconds. New locks are not issued in the last ten seconds. This is a conservative heuristic, **not a calibrated win probability or a guarantee**.

A flip is a sustained live model reversal, not merely a price crossing. Absolute agreement must reach 35% in the opposite direction using the same three-trade/two-second confirmation rule. The first meaningful direction establishes the baseline if there is no opening forecast. An on-screen amber alert records the time, price, previous and new directions; it can fire again only after a meaningful opposite reversal. Duplicate, stale, delayed, cross-venue or post-round data cannot create locks or alerts. A flip never rewrites an opening forecast or an existing lock. An opposing confirmed direction warns explicitly against the recorded lock. Reloads retain the recorded locks and alerts but discard unconfirmed streaks. In-page alerts require the dashboard to be open; background/push alerts are not enabled.

Lock outcomes compare the same venue's exact ending-minute close with the same fixed opening target. They have separate cumulative correct/incorrect/neutral/expired totals and a recent log, including locks recorded after a late join. They do not double-count an opening forecast in the learning model. Version-6 fixed-round stats and learned weights are migrated to version 7 without rewriting old outcomes; older storage is retained.

The model records factor alignment and conservatively changes bounded weights, shares up to 25% learned weight influence between horizons, and lets sufficiently sampled patterns influence the score. Existing version-5 learning weights and observations are carried forward while previous rolling outcomes remain separate from new fixed-round statistics. Old unresolved rolling forecasts are archived as expired rather than falsely scored. The original version-5 browser data is not overwritten. The latest 1,000 resolved records and pending predictions persist locally, with JSON export.

The dashboard must be active to collect and learn; iOS may suspend it in the background. This is an experimental model, not a calibrated probability, proven trading system, or automatic trading bot. These fixed rounds use the selected BTC/USD exchange and do not settle Kalshi or Polymarket contracts. Paper-test before using them in trading.

## Validation

Run npm test for model and mocked-dashboard checks, including official target matching, provider revisions, user-entered target verification, lock and flip confirmation, migration, and independent scoring. Run node --check Server.js and node --check app.js for syntax. Optional live feeds require configured accounts and have not been verified end-to-end.

## Version 12 — continuous checkpoint learning

The original opening forecasts, locks, results, official target lines, chart corrections
and music remain in place. `continuous-learning.js` adds an independent adaptive
layer on the live readings for BTC spot 5m / 15m, Polymarket 5m / 15m and Kalshi 15m.
There is no invented Kalshi 5-minute market.

- Up to 11 fresh, distinct checkpoints per round (1,000% more potential observations
  than a single opening observation). Each bucket may contribute only one snapshot,
  and snapshots stop ten seconds before expiry. Both exchange event time and browser
  receipt time must be in the same bucket. A resolved round has total training weight
  of exactly one, regardless of how many snapshots were captured.
- 29 bounded input terms include the original indicator score, other horizon, trend,
  returns, momentum, volatility, range, candle shape, available historical volume,
  exact target gap, time remaining, available matching order books, and session time.
  Missing quotes/volume are explicitly flagged. Spot labels use the exact confirmed
  close on the same venue; official markets use provider settlement for the exact
  verified market and target. Provisional/user-entered targets, revised targets, missing
  closes and expired samples do not become directional training labels.
- A bounded online logistic correction learns from resolved directional outcomes.
  The original and challenger readings are recorded before the outcome is known.
  A separate recent evaluation for each scope (up to 120 settled directional rounds)
  compares mean directional lean hits and squared error of score-derived probability
  proxies. The challenger remains in shadow until at least 30 rounds, including eight
  of each direction, a score-error improvement of 0.005, and no lower hit rate.
  Once qualified, it contributes 15–30% to the live score. If it loses qualification,
  the original engine controls the reading again. These are conservative heuristic
  gates, not statistical proof or guaranteed accuracy; the scores are not calibrated
  probabilities and checkpoints/scopes are correlated. Opening forecasts remain
  immutable and the original performance and lock statistics stay separate.
- The Continuous adaptive learning panel shows collected and learned checkpoints,
  independent per-scope round counts, shadow/live status, comparative performance,
  strongest correction weights, and observed trend/volatility/time regimes.
  The new state is saved separately in browser localStorage
  (`btcContinuousLearning_v1`), included in the existing JSON export and cleared by
  the existing explicit reset. Older learning data is retained under its prior keys.

Learning runs when the dashboard is active with fresh data, not when an iPhone
suspends the page or the browser is closed. A continuously running backend learner
would be a separate deployment. The upgrade does not increase external exchange
feed speed or fabricate unavailable provider data. It does not place trades.

Run all regression and learning tests with `npm test`.

## Version 13 — lower-latency predictions

- Each accepted, non-duplicate BTC trade now triggers both spot models and all
  applicable market models immediately, rather than waiting for the previous
  200 ms trade-calculation throttle. Round maintenance retains its 200 ms
  cadence and also runs immediately at a new boundary; confirmed history
  updates still resolve and create rounds directly.
- Shared EMA/RSI/MACD history and the common 29-input learning preparation are
  computed once per tick and reused across the relevant scopes. Each horizon
  still computes its original momentum, exact price-to-beat gap, order-book
  inputs, weights and shadow-validation score separately. The v12 reference
  regression covers 240 deterministic scenarios (1,200 scope evaluations),
  including active and shadow challengers; numerical outputs matched.
- The displayed BTC spot, current-vs-target gap and directional predictions
  use a lightweight 50 ms render target. History, statistics, and other
  detailed sections retain the 500 ms render cadence; the candlestick chart
  retains its 50 ms target. New targets, new windows, flips, locks and freshness
  transitions trigger structural refreshes promptly. Fresh book updates are
  incorporated by the next tick or the 50 ms refresh when no BTC tick arrives.
- The same 60-candle requirement, original learning/storage keys, exact
  settlement rules, 11 learning checkpoints, 80% lock agreement, three core
  indicator votes, three distinct trades and two seconds of sustained
  confirmation remain. The faster pipeline observes more real trades and
  can capture short reversals and earlier checkpoints; it does not fabricate
  additional trades or backdate predictions. Opening calls remain fixed.

The dashboard reports local computation timing. A local Node benchmark of
the complete two-horizon/five-scope numerical calculation was approximately
1.65x faster (median 0.126 ms to 0.076 ms per evaluation). These are
machine-specific benchmark results, not exchange latency or a guarantee of
performance on a phone. Actual data delivery and browser timers vary, and
faster readings do not establish live accuracy; remain guided by verified
forward outcome statistics.

