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

The direction forecast is based on the sign of the locked model score (UP or DOWN except exact zero). The existing threshold-based BUY UP/BUY DOWN/HOLD indicator remains separate, so weak forecasts can still show HOLD. Live indicator readings continue to update without changing the locked round. Blue dashed and purple solid chart guides represent the current five- and fifteen-minute targets, with dots at the actual opening boundaries; faint segments show prior recorded rounds. Targets and predictions persist across reloads.

The model records factor alignment and conservatively changes bounded weights, shares up to 25% learned weight influence between horizons, and lets sufficiently sampled patterns influence the score. Existing version-5 learning weights and observations are carried forward while previous rolling outcomes remain separate from new fixed-round statistics. Old unresolved rolling forecasts are archived as expired rather than falsely scored. The original version-5 browser data is not overwritten. The latest 1,000 resolved records and pending predictions persist locally, with JSON export.

The dashboard must be active to collect and learn; iOS may suspend it in the background. This is an experimental model, not a calibrated probability, proven trading system, or automatic trading bot. These fixed rounds use the selected BTC/USD exchange and do not settle Kalshi or Polymarket contracts. Paper-test before using them in trading.

## Validation

Run npm test for the model checks. Run node --check Server.js and node --check app.js for syntax. Optional live feeds require configured accounts and have not been verified end-to-end.
