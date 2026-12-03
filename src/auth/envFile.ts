import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Save or update `IQ_SSID` in a `.env` file.
 *
 * Opt-in helper. The library never calls it on its own; wire it to
 * `PasswordSession({ onRefresh })` if you want sessions persisted.
 */
export function writeSsidToEnvFile(ssid: string, envFilePath: string = join(process.cwd(), '.env')): void {
  let content = existsSync(envFilePath) ? readFileSync(envFilePath, 'utf8') : '';
  if (/^IQ_SSID=/m.test(content)) {
    content = content.replace(/^IQ_SSID=.*$/m, () => `IQ_SSID=${ssid}`);
  } else {
    if (content.length && !content.endsWith('\n')) content += '\n';
    content += `IQ_SSID=${ssid}\n`;
  }
  writeFileSync(envFilePath, content, { encoding: 'utf8', mode: 0o600 });
}
