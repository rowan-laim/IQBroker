/**
 * Run with: node --env-file=.env --import tsx examples/quickstart.ts
 * .env needs IQ_SSID, or IQ_EMAIL and IQ_PASSWORD. Uses the practice balance.
 */
import { BALANCE_TYPE, IQClient, createConsoleLogger, sessionFromEnv } from '../src/index.js';

const client = new IQClient({
  session: sessionFromEnv(),
  logger: createConsoleLogger({ level: 'info' }),
});

await client.connect();
const practice = await client.balances.select({ type: BALANCE_TYPE.PRACTICE });
console.log(`practice balance: ${practice.amount} ${practice.currency ?? ''}`);

const candles = await client.candles.get({ activeId: 1, size: 60, count: 5 });
console.log('last candles:', candles);

const sub = client.candles.subscribe({ activeId: 1, size: 60 }, (c) => console.log('live', c.close));
setTimeout(() => {
  sub.unsubscribe();
  client.disconnect();
}, 10_000);
