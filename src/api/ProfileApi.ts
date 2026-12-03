import { METHOD } from '../protocol/constants.js';
import type { Transport } from '../transport/WebSocketTransport.js';

/** The signed-in user's profile. */
export class ProfileApi {
  constructor(private readonly transport: Transport) {}

  /** Raw profile payload from `core.get-profile`. It includes `user_id`. */
  get(): Promise<Record<string, any>> {
    return this.transport.call(METHOD.GET_PROFILE);
  }
}
