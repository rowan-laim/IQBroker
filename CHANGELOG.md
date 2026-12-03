# Changelog

## 2.0.0

Rewritten in TypeScript with a layered structure. **Breaking.**

### Changed
- `BrokerClient` with merged methods is now `IQClient` with composed domains (`client.candles.get(...)`).
- Ships ESM and CommonJS builds with type declarations. `files` now contains only `dist`, `README.md`, `LICENSE`, `CHANGELOG.md`.
- Auth is passed as a `SessionProvider` instead of options read from the environment.
- Errors are a typed hierarchy with stable `code` values.
- The placer registry is an instance, not a mutable global.
- RSI and other local indicator math were removed: they are not a broker concern.

### Security
- **TLS certificate verification is on by default** for the WebSocket and the HTTP login. Previously both disabled it.
- The library no longer writes your session id into `.env`. Persisting is opt-in through `onRefresh`.
- `dotenv` is no longer a dependency; no `.env` file is loaded implicitly.

### Fixed
- Concurrent orders could resolve each other's promise; pushed frames now settle one matching order.
- Reconnect resubscribes with the exact version each subscription was created with.
- `local_time` is always a non-negative 32-bit integer.
- Every public method rejects with a typed error instead of sometimes throwing synchronously.
- `normalizeCandle` returns `null` for unusable input instead of a zero candle stamped with the current time.
- Trade records no longer receive invented default values; unknown fields stay `null`.
- Invalid-credential login failures are `AuthenticationError`.
