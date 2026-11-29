# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-11-29

### Added
- **Trade History & Reconciliation Module** (`src/client/methods/tradeHistory.js`)
  - `getTradeById()` - Retrieve specific trade by ID for reconciliation when position-changed loses track
  - `getRecentTrades()` - Get last N trades across all assets with date/status filtering
  - `getTradesByDateRange()` - Query trades within a specific date range
  - `getTradeOutcome()` - Check outcome of a specific trade by ID
  - `invalidateTradeCache()` - Clear internal cache after trade operations
- **Playwright support** - Browser session capture via CDP for SSID extraction
- **WebSocket payload capture utilities** - For debugging and protocol analysis

### Fixed
- **Socket: Eliminate 6000ms delay** on option result ack — resolve in max 150ms
- **Socket: Preserve two-phase payload frames** for non-option requests while maintaining fast option ack
- **Trade: Harden turbo placement UNCERTAIN** — late-arriving option ID recovery via TradeReconciler
- **Auth: Resilient HTTPS fallback** for Windows self-signed/proxy leaf cert verification

### Changed
- **Trade: OrderIdGenerator** — incremental A100GH-format order IDs
- **Trade: TradeReconciler** — WebSocket + History API fallback reconciliation
- **Candles: OHLC normalization** — unwrap envelopes, quiet socket reconnect logs
- **Dependencies** - Added `playwright` as direct dependency (was peer-only)

### Infrastructure
- Full test suite (6/6 passing) with standalone verification
- ESM + CommonJS dual package support via `exports` field

---

## [0.1.0] - 2026-11-15 (Initial Release)

### Added
- Standalone IQBroker package for IQ Option / IQ Broker (Quadcode protocol)
- Headless HTTP login and session management
- Browser-assisted session capture via Playwright & CDP
- Persistent WebSocket connection with request-correlation and heartbeats
- Candle retrieval (historical & real-time streaming)
- Balance management (real, practice, tournament, account switching)
- Instrument metadata and asset schedule resolution
- Hardened trade execution (Turbo, Binary, Blitz, Digital) with duration and response guards
- Pluggable order placers and in-memory trade lifecycle management
- Trade settlement, live P&L tracking, and deferred execution

---

## Links
- [NPM Package](https://www.npmjs.com/package/iqbroker)
- [GitHub Repository](https://github.com/rowan-laim/iqbroker)