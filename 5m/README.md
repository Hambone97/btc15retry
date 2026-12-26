# BTC 5-Minute Predictor (v1)

A standalone dashboard under `/5m/`, using the v28 shared prediction engine and a dedicated Polymarket five-minute application, phase-calibration module and research storage. It does not replace the existing 15-minute site.

- Tracks only BTC five-minute Polymarket contracts (`btc-updown-5m-<opening Unix seconds>`) and the official 300-second window. Live Coinbase trades and Polymarket contract books are independent feeds; spot BTC is a proxy rather than the official settlement benchmark. A missing target remains unverified.
- Recalculates on every accepted BTC trade; quote-only updates coalesce at 16 ms, and foreground updates target 33 ms. A longer 15-minute spot indicator remains internal context, but no 15-minute Polymarket contracts are collected or scored.
- Records the first eligible direction and the first eligible lock at a model-estimated 71% threshold, with separate settled-outcome counts for each. An estimate is not a guarantee; the calibration module collects only verified local 5m checkpoints and requires sufficient two-sided out-of-sample evidence before enabling challengers.
- All browser state uses `btc5m:` keys, including official targets, learning, calibration, pattern learning, research, chart corrections and optional backend configuration. This purposely starts a fresh cohort, leaving the existing predictor's data unchanged. Browser-local learning requires the dashboard to run; it is not a hosted always-on learner.
- No orders are executed. The optional backend accepts only an explicitly provided configuration.
- Test: from the repository root, run `node --test 5m/*.test.js`. Tests cover scope isolation, target/quote fallback and rollover, persistence, calibrated-model gates, verified accuracy and lock thresholds, and frame/quote scheduling.
