# iqbroker

A typed Node.js client for the IQ Option (Quadcode) WebSocket API: candles, balances, positions, and order placement for binary, turbo, blitz and digital options.

> **Unofficial.** Not affiliated with or endorsed by IQ Option. The API is undocumented and can change without notice.
> **Trading is risky.** Test on a practice balance first. You are responsible for every order your code places.

## Install

```bash
npm install iqbroker
```

Requires Node 18+. Works with both `import` and `require`.

## Quick start

```ts
import { IQClient, sessionFromEnv, BALANCE_TYPE } from 'iqbroker';

const client = new IQClient({ session: sessionFromEnv() }); // IQ_SSID, or IQ_EMAIL + IQ_PASSWORD
await client.connect();

const practice = await client.balances.select({ type: BALANCE_TYPE.PRACTICE });
const candles = await client.candles.get({ activeId: 1, size: 60, count: 100 });
console.log(practice.amount, candles.at(-1));

client.disconnect();
```

## Authentication

| Provider | Use when |
| --- | --- |
| `StaticSession(ssid)` | You already have a session id. It cannot refresh. |
| `PasswordSession({ email, password })` | You want automatic re-login when the ssid expires. |
| `sessionFromEnv()` | Read `IQ_SSID` and/or `IQ_EMAIL` + `IQ_PASSWORD` from the environment. |
| `captureBrowserSession()` from `iqbroker/browser-auth` | The account has 2FA or a captcha. Needs `playwright`. |

The library never writes files on its own. To persist a refreshed session, pass `onRefresh` to `PasswordSession` (the opt-in `writeSsidToEnvFile` helper is available). It does not load `.env` files; use `node --env-file=.env`.

TLS certificates are verified on every connection.

## Layout

Each domain is a property of the client:

| Property | What it does |
| --- | --- |
| `client.balances` | list, select, and watch balances |
| `client.candles` | history, live candles, tick quotes |
| `client.positions` | open/closed positions, orders, live updates |
| `client.options` | turbo, binary, blitz orders; sell; rollover |
| `client.digital` | digital instruments, prices, orders |
| `client.assets` | instrument data, initialization bundle, payouts |
| `client.profile` | user profile |
| `client.indicators` | broker-side indicator scripts |

Every method returns a promise (bad input rejects, it never throws synchronously). Every subscription returns `{ unsubscribe() }`.

## Placing orders safely

`executeTrade` runs a fixed pipeline: choose expiry, validate it, run your `beforePlace` check, send, and classify the answer.

```ts
import { executeTrade, TradeLedger, TradeReconciler, toWireValue,
         PlacementRejectedError, UncertainOutcomeError } from 'iqbroker';

const ledger = new TradeLedger();
const reconciler = new TradeReconciler().attach(client);

try {
  const { placeId, record } = await executeTrade(client, {
    product: 'binary',
    asset: { activeId: 1, symbol: 'EUR/USD' },
    direction: 'call',
    stake: 1,
    timeframeSeconds: 300,
    wireValue: toWireValue(1.0842, 6),
    userBalanceId: practice.id,
    onRecoverUncertain: reconciler.asRecoveryHook({ activeId: 1, direction: 'call', stake: 1 }),
  }, { ledger });
} catch (err) {
  if (err instanceof PlacementRejectedError) { /* the broker refused: safe to retry */ }
  if (err instanceof UncertainOutcomeError)  { /* may have filled: check positions before retrying */ }
}
```

Only a confirmed order is returned or recorded. The ledger is optional and in-memory.

## Errors

All errors extend `IQError` and carry a stable `code`: `AuthenticationError`, `RequestTimeoutError`, `RequestRejectedError`, `TransportError`, `InvalidArgumentError`, `InvalidDurationError`, `PlacementRejectedError`, `UncertainOutcomeError`.

## Logging

Silent by default. Pass `logger: createConsoleLogger({ level: 'debug' })`, or any object with `debug/info/warn/error` (pino and winston both fit).

## Project structure

```
src/
  protocol/    wire constants and frame types (no logic)
  transport/   socket, reconnect, request correlation, subscriptions
  auth/        session providers, HTTP login, browser capture (subpath)
  api/         one class per domain, plus response mappers
  client/      IQClient: composes the API classes
  trading/     placers, guards, executeTrade, recovery
  ledger/      optional trade records and statistics
  timing/      pure expiry math
  assets/      pure display names, categories, schedules
```

Dependencies only point downward: protocol, transport, auth, api, client, trading.

## Development

```bash
npm run typecheck && npm test && npm run build
npm run docs   # TypeDoc API site into docs/api
```

## License

MIT
