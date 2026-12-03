/**
 * Supplies the session id (`ssid`) the WebSocket authenticates with.
 *
 * Implement this to plug in your own storage or login flow. `refresh` is
 * optional: without it, a rejected ssid surfaces as an `AuthenticationError`.
 */
export interface SessionProvider {
  /** The current ssid, or an empty string when none is known yet. */
  getSsid(): string | Promise<string>;
  /** Obtain a new ssid after the old one was rejected or is missing. */
  refresh?(info: { reason: string; previousSsid: string }): Promise<string>;
}
