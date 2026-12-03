/**
 * Browser-assisted session capture (`iqbroker/browser-auth`).
 *
 * Use this when an account has 2FA or a captcha that plain HTTP login cannot
 * pass. It opens Chromium through Playwright, lets you sign in, and returns
 * the session id. Playwright is an optional peer dependency and is loaded
 * only when you call this function.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { IQError } from '../../errors.js';

export const DEFAULT_TRADEROOM_URL = 'https://iqoption.com/traderoom';
export const DEFAULT_PROFILE_DIR = '.browser-profile';

export interface CaptureBrowserSessionOptions {
  traderoomUrl?: string;
  /** Persistent profile directory, so you stay signed in between runs. */
  profileDir?: string;
  headless?: boolean;
  /** Give up waiting after this many milliseconds. Default 120000. */
  timeoutMs?: number;
  /** Optional credentials to pre-fill into the login form. */
  email?: string;
  password?: string;
}

export interface CapturedSession {
  ssid: string;
  /** Close the browser. Call this when you are done. */
  close(): Promise<void>;
}

/** Shorten an ssid for logs, e.g. `abc123…wxyz`. */
export function maskSsid(ssid: string): string {
  if (!ssid || ssid.length < 10) return '(short/empty)';
  return `${ssid.slice(0, 6)}…${ssid.slice(-4)}`;
}

export async function captureBrowserSession(options: CaptureBrowserSessionOptions = {}): Promise<CapturedSession> {
  let playwright: typeof import('playwright');
  try {
    playwright = await import('playwright');
  } catch (err) {
    throw new IQError('Playwright is required for browser session capture. Run: npm install playwright', 'IQ_ERROR', {
      cause: err,
    });
  }

  const profileDir = resolve(process.cwd(), options.profileDir ?? DEFAULT_PROFILE_DIR);
  const timeoutMs = options.timeoutMs ?? 120_000;
  mkdirSync(profileDir, { recursive: true });

  const headless = options.headless ?? false;
  const context = await playwright.chromium.launchPersistentContext(profileDir, {
    headless,
    viewport: headless ? { width: 1280, height: 720 } : null,
  });
  const close = async () => {
    try {
      await context.close();
    } catch {
      /* already closed */
    }
  };

  try {
    const page = context.pages()[0] ?? (await context.newPage());

    const ssid = await new Promise<string>((resolveSsid, rejectSsid) => {
      let done = false;
      const found = (value: string) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolveSsid(value);
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        rejectSsid(new IQError(`timed out waiting for a browser session after ${timeoutMs}ms`));
      }, timeoutMs);

      void (async () => {
        try {
          const cookies = await context.cookies('https://iqoption.com');
          const hit = cookies.find((c) => c.name === 'ssid' && c.value);
          if (hit) return found(hit.value);

          const cdp = await context.newCDPSession(page);
          await cdp.send('Network.enable');
          cdp.on('Network.webSocketFrameSent', ({ response }) => {
            try {
              const payload = JSON.parse(response.payloadData) as { name?: string; msg?: { ssid?: string } };
              if (payload.name === 'authenticate' && payload.msg?.ssid) found(payload.msg.ssid);
            } catch {
              /* not JSON */
            }
          });

          await page.goto(options.traderoomUrl ?? DEFAULT_TRADEROOM_URL, { waitUntil: 'domcontentloaded' }).catch(() => {});
          await prefillLogin(page, options);
        } catch (err) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          rejectSsid(err);
        }
      })();
    });

    return { ssid, close };
  } catch (err) {
    await close();
    throw err;
  }
}

async function prefillLogin(
  page: import('playwright').Page,
  { email, password }: CaptureBrowserSessionOptions,
): Promise<void> {
  if (!email || !password) return;
  try {
    await page.waitForTimeout(1500);
    const emailInput = await page.$('input[name="email"], input[type="email"], input[name="username"]');
    const passInput = await page.$('input[name="password"], input[type="password"]');
    if (!emailInput || !passInput) return;
    await emailInput.fill(email);
    await passInput.fill(password);
    const submit = await page.$('button[type="submit"], button:has-text("Log in"), button:has-text("Sign in")');
    await submit?.click();
  } catch {
    /* best effort: the user can finish signing in by hand */
  }
}
