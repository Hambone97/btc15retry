# BTC Adaptive Predictor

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

## Learning and timing

Incoming trades are processed as received. A 50ms foreground chart redraw interval and 500ms visual refresh are targets, not guarantees or data update frequencies. Historical candles are loaded initially and repaired roughly once a minute; fallback price polling runs every five seconds. True 100µs exchange-to-browser latency cannot be guaranteed. Displayed latency is clock-dependent; local processing timing is not end-to-end latency.

Forecasts now lock on fixed Eastern Time boundaries (5m at :00/:05/:10/... and 15m at :00/:15/:30/:45). At 3:30 ET, the closing price of the 3:29 one-minute candle becomes the shared price to beat for the new 5m and 15m rounds. The 5m target resets at 3:35; the 15m target stays fixed through 3:45. At settlement, the exact preceding one-minute candle close is compared with the locked entry (above or below; exact ties neutral). Only confirmed historical REST candles requested after their minute has closed can establish reference/settlement prices, and they must be from the same venue. A boundary-triggered refresh and five-second retry obtain the data; no new forecast is backdated if it cannot be issued within 20 seconds. In that case the historical reference may be shown, but that round is not scored. Missing closing data is recovered from available same-venue historical candles for up to four hours; otherwise the forecast expires. This is an exchange-specific reference price, not a guaranteed Kalshi or Polymarket settlement value.

The opening direction forecast is based on the sign of the opening model score (UP or DOWN except exact zero). The existing threshold-based BUY UP/BUY DOWN/HOLD indicator remains separate, so weak forecasts can still show HOLD. Live indicator readings continue to update without changing the locked round. Blue dashed and purple solid chart guides represent the current five- and fifteen-minute targets, with dots at the actual opening boundaries; faint segments show prior recorded rounds. Targets and predictions persist across reloads. The reference is also pinned when the page first joins an in-progress round; no opening prediction is fabricated for a late join.

### High-agreement locks and flip alerts

A **high-agreement lock** is distinct from the immutable opening forecast. Once per round, on fresh BTC trades from that round's venue, it locks UP or DOWN when the absolute weighted model score is at least 80%, at least three of EMA/RSI/MACD/momentum vote that way, and the BTC price is on the predicted side of the fixed target by a buffer. The buffer is the larger of 0.01% of the target or half the mean absolute one-minute close change over the last 15 intervals scaled by the square root of remaining round minutes (minimum one minute). Confirmation needs at least three distinct trade observations spanning at least two seconds of both exchange and receipt time, without a gap over seven seconds. New locks are not issued in the last ten seconds. This is a conservative heuristic, **not a calibrated win probability or a guarantee**.

A flip is a sustained live model reversal, not merely a price crossing. Absolute agreement must reach 35% in the opposite direction using the same three-trade/two-second confirmation rule. The first meaningful direction establishes the baseline if there is no opening forecast. An on-screen amber alert records the time, price, previous and new directions; it can fire again only after a meaningful opposite reversal. Duplicate, stale, delayed, cross-venue or post-round data cannot create locks or alerts. A flip never rewrites an opening forecast or an existing lock. An opposing confirmed direction warns explicitly against the recorded lock. Reloads retain the recorded locks and alerts but discard unconfirmed streaks. In-page alerts require the dashboard to be open; background/push alerts are not enabled.

Lock outcomes compare the same venue's exact ending-minute close with the same fixed opening target. They have separate cumulative correct/incorrect/neutral/expired totals and a recent log, including locks recorded after a late join. They do not double-count an opening forecast in the learning model. Version-6 fixed-round stats and learned weights are migrated to version 7 without rewriting old outcomes; older storage is retained.

The model records factor alignment and conservatively changes bounded weights, shares up to 25% learned weight influence between horizons, and lets sufficiently sampled patterns influence the score. Existing version-5 learning weights and observations are carried forward while previous rolling outcomes remain separate from new fixed-round statistics. Old unresolved rolling forecasts are archived as expired rather than falsely scored. The original version-5 browser data is not overwritten. The latest 1,000 resolved records and pending predictions persist locally, with JSON export.

The dashboard must be active to collect and learn; iOS may suspend it in the background. This is an experimental model, not a calibrated probability, proven trading system, or automatic trading bot. These fixed rounds use the selected BTC/USD exchange and do not settle Kalshi or Polymarket contracts. Paper-test before using them in trading.

## Validation

Run npm test for model and mocked-dashboard checks, including lock and flip confirmation, migration, and independent scoring. Run node --check Server.js and node --check app.js for syntax. Optional live feeds require configured accounts and have not been verified end-to-end.
