# BTC Adaptive Predictor

Mobile-friendly research dashboard with 5-minute and 15-minute rolling BTC/USD forecasts, a responsive one-minute candlestick chart, Eastern clock, separate learning models, pattern tracking and persistent correct/incorrect/neutral/expired results.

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

Forecasts are recorded at most once per minute per timeframe and venue, with the actual entry trade timestamp, direction and factor snapshot. Older forecasts remain pending rather than being overwritten. They resolve only using a same-venue trade from the target time through 10 seconds after it; missing outcomes expire without being scored. Changes within 0.02% or HOLD predictions count as neutral. The system records individual factor alignment and conservatively changes bounded weights, shares up to 25% learned weight influence between horizons, and lets sufficiently sampled patterns influence the score. Each timeframe maintains cumulative counts. The latest 1,000 resolved records and all pending predictions persist in localStorage, with JSON export. Previous incompatible storage versions are not overwritten or included in new results.

The dashboard must be active to collect and learn; iOS may suspend it in the background. This is an experimental model, not a calibrated probability, proven trading system, or automatic trading bot. Rolling forecasts do not settle Kalshi or Polymarket contracts. Paper-test before using them in trading.

## Validation

Run npm test for the model checks. Run node --check Server.js and node --check app.js for syntax. Optional live feeds require configured accounts and have not been verified end-to-end.
