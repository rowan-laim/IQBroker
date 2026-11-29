/**
 * Trade History & Reconciliation Module
 * 
 * Implements:
 * 1. getTradeHistory - retrieves trades placed minutes/hours ago
 * 2. getTradeById - get specific trade details by ID (for reconciliation)
 * 3. getRecentTrades - get last N trades with limit and date filters
 * 4. getTradeOutcome - checks outcome of a specific trade
 * 5. subscribePositionChanged - real-time position tracking with live P&L
 * 6. reconcileTrade - fallback reconciliation when position-changed fails
 * 7. Live profit tracking before trade close
 */
const { METHOD, STREAM, INSTRUMENT_TYPE, DIRECTION } = require('../../protocol/constants');
const {
  flattenPositions,
  summarizeServerTrade,
  matchesIntent,
  pickBestMatch,
  toRecoveredPlaceReply,
  awaitingServerId,
  PRODUCT_TO_INSTRUMENT,
} = require('../../trade/tradeRecovery');

const DEFAULT_INSTRUMENT_TYPES = Object.values(INSTRUMENT_TYPE);

function createTradeHistory(socket) {
  // Cache for fetched positions to avoid repeated calls
  let positionsCache = null;
  let cacheTimestamp = 0;
  const CACHE_TTL_MS = 5000; // 5 second cache

  /**
   * Fetch all positions (closed + open) with caching
   */
  async function fetchAllPositions({ userBalanceId, instrumentTypes = DEFAULT_INSTRUMENT_TYPES, limit = 500 } = {}) {
    const now = Date.now();
    if (positionsCache && (now - cacheTimestamp) < CACHE_TTL_MS) {
      return positionsCache;
    }

    const reply = await socket.call(METHOD.GET_POSITIONS, {
      user_balance_id: userBalanceId,
      instrument_types: instrumentTypes,
      offset: 0,
      limit,
    }, { version: '4.0' });

    positionsCache = flattenPositions(reply);
    cacheTimestamp = now;
    return positionsCache;
  }

  /**
   * Invalidate cache
   */
  function invalidateCache() {
    positionsCache = null;
    cacheTimestamp = 0;
  }

  return {
    /**
     * Get trade history (closed positions) for an asset
     * Uses portfolio.get-positions with appropriate filters
     * 
     * @param {object} params
     * @param {number} params.userBalanceId
     * @param {number} params.activeId - asset ID
     * @param {string[]} [params.instrumentTypes] - default: all option types
     * @param {number} [params.offset=0]
     * @param {number} [params.limit=100]
     * @param {number} [params.from] - timestamp ms (start time)
     * @param {number} [params.to] - timestamp ms (end time)
     * @returns {Promise<Array>} Array of closed positions with outcomes
     */
    async getTradeHistory({
      userBalanceId,
      activeId,
      instrumentTypes = DEFAULT_INSTRUMENT_TYPES,
      offset = 0,
      limit = 100,
      from,
      to,
    } = {}) {
      if (!userBalanceId || !activeId) {
        throw new Error('getTradeHistory requires userBalanceId and activeId');
      }

      const positions = await fetchAllPositions({ userBalanceId, instrumentTypes, limit: Math.max(limit + offset, 500) });

      // Filter by activeId and closed status
      let filtered = positions
        .filter(p => Number(p.active_id || p.activeId) === activeId)
        .filter(p => {
          const status = String(p.status || '').toLowerCase();
          return status === 'closed' || status === 'expired' || status === 'won' || status === 'lost';
        });

      // Client-side date filtering (API may not support from/to)
      if (from) {
        filtered = filtered.filter(p => {
          const openTime = parseTimestamp(p.open_time || p.created || p.opened_at);
          return openTime && openTime >= from;
        });
      }
      if (to) {
        filtered = filtered.filter(p => {
          const closeTime = parseTimestamp(p.close_time || p.closed_at || p.expired);
          return closeTime && closeTime <= to;
        });
      }

      // Sort by close_time descending (most recent first)
      filtered.sort((a, b) => {
        const aTime = parseTimestamp(a.close_time || a.closed_at || a.expired) || 0;
        const bTime = parseTimestamp(b.close_time || b.closed_at || b.expired) || 0;
        return bTime - aTime;
      });

      // Apply offset/limit
      return filtered.slice(offset, offset + limit).map(normalizeClosedPosition);
    },

    /**
     * Get a specific trade by ID (for reconciliation when position-changed fails)
     * Searches across all instrument types and returns full trade details
     * 
     * @param {object} params
     * @param {number} params.userBalanceId
     * @param {string|number} params.tradeId - position ID, order ID, or external ID
     * @param {string[]} [params.instrumentTypes] - default: all
     * @param {number} [params.limit=500] - how many positions to search
     * @returns {Promise<object|null>} Full trade details or null if not found
     */
    async getTradeById({ userBalanceId, tradeId, instrumentTypes = DEFAULT_INSTRUMENT_TYPES, limit = 500 }) {
      if (!userBalanceId || !tradeId) {
        throw new Error('getTradeById requires userBalanceId and tradeId');
      }

      const searchId = String(tradeId);
      const positions = await fetchAllPositions({ userBalanceId, instrumentTypes, limit });

      // Search in both closed and open positions
      const found = positions.find(p => 
        String(p.id || p.position_id || p.order_id || p.external_id) === searchId
      );

      if (!found) return null;

      const status = String(found.status || '').toLowerCase();
      const isClosed = status === 'closed' || status === 'expired' || status === 'won' || status === 'lost';
      
      return isClosed ? normalizeClosedPosition(found) : normalizeOpenPosition(found);
    },

    /**
     * Get recent trades across all assets (last N trades)
     * 
     * @param {object} params
     * @param {number} params.userBalanceId
     * @param {number} [params.limit=20] - number of trades to return
     * @param {string[]} [params.instrumentTypes] - default: all option types
     * @param {number} [params.from] - timestamp ms (start time filter)
     * @param {number} [params.to] - timestamp ms (end time filter)
     * @param {string} [params.status] - 'closed' | 'open' | 'all' (default: 'closed')
     * @returns {Promise<Array>} Array of trades sorted by time (most recent first)
     */
    async getRecentTrades({
      userBalanceId,
      limit = 20,
      instrumentTypes = DEFAULT_INSTRUMENT_TYPES,
      from,
      to,
      status = 'closed', // 'closed', 'open', 'all'
    } = {}) {
      if (!userBalanceId) {
        throw new Error('getRecentTrades requires userBalanceId');
      }

      const positions = await fetchAllPositions({ userBalanceId, instrumentTypes, limit: 500 });

      let filtered = positions;

      // Filter by status
      if (status === 'closed') {
        filtered = filtered.filter(p => {
          const s = String(p.status || '').toLowerCase();
          return s === 'closed' || s === 'expired' || s === 'won' || s === 'lost';
        });
      } else if (status === 'open') {
        filtered = filtered.filter(p => {
          const s = String(p.status || '').toLowerCase();
          return s === 'open' || s === 'pending' || s === 'active';
        });
      }
      // 'all' = no status filter

      // Date filtering
      if (from) {
        filtered = filtered.filter(p => {
          const openTime = parseTimestamp(p.open_time || p.created || p.opened_at);
          return openTime && openTime >= from;
        });
      }
      if (to) {
        filtered = filtered.filter(p => {
          const closeTime = parseTimestamp(p.close_time || p.closed_at || p.expired);
          return closeTime && closeTime <= to;
        });
      }

      // Sort by relevant time (close_time for closed, open_time for open)
      filtered.sort((a, b) => {
        const aTime = status === 'open' 
          ? parseTimestamp(a.open_time || a.created || a.opened_at) || 0
          : parseTimestamp(a.close_time || a.closed_at || a.expired || a.open_time) || 0;
        const bTime = status === 'open'
          ? parseTimestamp(b.open_time || b.created || b.opened_at) || 0
          : parseTimestamp(b.close_time || b.closed_at || b.expired || b.open_time) || 0;
        return bTime - aTime;
      });

      return filtered.slice(0, limit).map(p => {
        const s = String(p.status || '').toLowerCase();
        const isClosed = s === 'closed' || s === 'expired' || s === 'won' || s === 'lost';
        return isClosed ? normalizeClosedPosition(p) : normalizeOpenPosition(p);
      });
    },

    /**
     * Get trades within a date range
     * 
     * @param {object} params
     * @param {number} params.userBalanceId
     * @param {number} params.from - start timestamp ms
     * @param {number} params.to - end timestamp ms
     * @param {string[]} [params.instrumentTypes]
     * @param {number} [params.limit=100]
     * @returns {Promise<Array>}
     */
    async getTradesByDateRange({ userBalanceId, from, to, instrumentTypes = DEFAULT_INSTRUMENT_TYPES, limit = 100 }) {
      if (!userBalanceId || !from || !to) {
        throw new Error('getTradesByDateRange requires userBalanceId, from, and to');
      }
      return this.getRecentTrades({ userBalanceId, instrumentTypes, from, to, limit, status: 'all' });
    },

    /**
     * Get outcome of a specific trade by ID (alias for getTradeById for closed trades)
     * 
     * @param {object} params
     * @param {number} params.userBalanceId
     * @param {string|number} params.positionId - position/order ID
     * @returns {Promise<object|null>} Trade outcome or null if not found
     */
    async getTradeOutcome({ userBalanceId, positionId }) {
      return this.getTradeById({ userBalanceId, tradeId: positionId });
    },

    /**
     * Get all open positions for an asset (live tracking)
     */
    async getOpenPositions({ userBalanceId, activeId, instrumentTypes = DEFAULT_INSTRUMENT_TYPES }) {
      if (!userBalanceId || !activeId) {
        throw new Error('getOpenPositions requires userBalanceId and activeId');
      }

      const positions = await fetchAllPositions({ userBalanceId, instrumentTypes });

      return positions
        .filter(p => Number(p.active_id || p.activeId) === activeId)
        .filter(p => {
          const status = String(p.status || '').toLowerCase();
          return status === 'open' || status === 'pending' || status === 'active';
        })
        .map(normalizeOpenPosition);
    },

    /**
     * Invalidate the positions cache (call after placing/closing a trade)
     */
    invalidateCache,
  };
}

function normalizeClosedPosition(p) {
  const raw = p.raw_event || p;
  return {
    id: p.id || p.position_id || p.order_id || p.external_id,
    orderId: p.order_id || p.id,
    positionId: p.position_id || p.id,
    activeId: Number(p.active_id || p.activeId),
    direction: normalizeDirection(p.direction),
    product: productFromType(p.instrument_type || p.type),
    stake: Number(p.invest || p.buy_amount || p.amount || p.price || 0),
    entryPrice: Number(p.open_quote || p.openPrice || p.open_quote || 0),
    exitPrice: Number(p.close_quote || p.closePrice || p.close_quote || p.current_price || 0),
    profit: Number(p.profit || p.profit_amount || p.pnl || 0),
    status: String(p.status || '').toLowerCase(),
    openedAt: parseTimestamp(p.open_time || p.created || p.opened_at),
    closedAt: parseTimestamp(p.close_time || p.closed_at || p.expired),
    raw,
  };
}

function normalizeOpenPosition(p) {
  const raw = p.raw_event || p;
  const currentQuote = Number(p.current_price || p.current_quote || p.quote || p.open_quote || 0);
  const entryQuote = Number(p.open_quote || p.openPrice || p.open_quote || 0);
  const stake = Number(p.invest || p.buy_amount || p.amount || p.price || 0);
  const direction = normalizeDirection(p.direction);
  
  // Calculate live P&L
  let liveProfit = 0;
  if (currentQuote > 0 && entryQuote > 0 && stake > 0) {
    const diff = direction === 'call' ? currentQuote - entryQuote : entryQuote - currentQuote;
    liveProfit = diff * stake; // Simplified - actual calc depends on instrument
  }

  return {
    id: p.id || p.position_id || p.order_id || p.external_id,
    orderId: p.order_id || p.id,
    positionId: p.position_id || p.id,
    activeId: Number(p.active_id || p.activeId),
    direction,
    product: productFromType(p.instrument_type || p.type),
    stake,
    entryPrice: entryQuote,
    currentPrice: currentQuote,
    liveProfit,
    liveProfitPercent: stake > 0 ? (liveProfit / stake) * 100 : 0,
    status: String(p.status || '').toLowerCase(),
    openedAt: parseTimestamp(p.open_time || p.created || p.opened_at),
    expiresAt: parseTimestamp(p.expired || p.expiration_time || p.close_time),
    raw,
  };
}

function createPositionTracker(socket) {
  const listeners = new Map(); // positionId -> { onUpdate, onClose }
  let subscribed = false;

  return {
    /**
     * Subscribe to position-changed for real-time updates
     * 
     * @param {object} params
     * @param {number} params.userId
     * @param {number} params.userBalanceId
     * @param {string[]} [params.instrumentTypes]
     * @param {function} params.onChange - callback(msg)
     * @returns {{unsubscribe: function}}
     */
    subscribePositionChanged({ userId, userBalanceId, instrumentTypes = Object.values(INSTRUMENT_TYPE), onChange }) {
      if (!userId || !userBalanceId) {
        throw new Error('subscribePositionChanged requires userId and userBalanceId');
      }

      const types = instrumentTypes.length ? instrumentTypes : Object.values(INSTRUMENT_TYPE);
      
      for (const instrumentType of types) {
        socket.subscribe(
          STREAM.POSITION_CHANGED,
          { routingFilters: { user_id: userId, user_balance_id: userBalanceId, instrument_type: instrumentType } },
          { version: '3.0' }
        );
      }

      const handler = (msg) => {
        const normalized = normalizePositionPush(msg);
        onChange(normalized);
        
        // Check for position close
        if (normalized.status === 'closed' || normalized.status === 'expired') {
          const listener = listeners.get(String(normalized.id));
          if (listener?.onClose) listener.onClose(normalized);
        }
      };

      socket.on(`push:${STREAM.POSITION_CHANGED_PUSH}`, handler);

      return {
        unsubscribe: () => {
          socket.off(`push:${STREAM.POSITION_CHANGED_PUSH}`, handler);
          for (const instrumentType of types) {
            socket.unsubscribe(
              STREAM.POSITION_CHANGED,
              { routingFilters: { user_id: userId, user_balance_id: userBalanceId, instrument_type: instrumentType } },
              { version: '3.0' }
            );
          }
        },
      };
    },

    /**
     * Track a specific position by ID with live P&L updates
     * 
     * @param {object} params
     * @param {number|string} params.positionId
     * @param {function} params.onUpdate - callback({ id, liveProfit, liveProfitPercent, currentPrice, status })
     * @param {function} [params.onClose] - callback(finalResult)
     * @returns {{unsubscribe: function}}
     */
    trackPosition({ positionId, onUpdate, onClose }) {
      const pid = String(positionId);
      
      const handler = (msg) => {
        const normalized = normalizePositionPush(msg);
        if (String(normalized.id) === pid) {
          onUpdate(normalized);
          
          if ((normalized.status === 'closed' || normalized.status === 'expired') && onClose) {
            onClose(normalized);
          }
        }
      };

      socket.on(`push:${STREAM.POSITION_CHANGED_PUSH}`, handler);
      listeners.set(pid, { onUpdate, onClose });

      return {
        unsubscribe: () => {
          socket.off(`push:${STREAM.POSITION_CHANGED_PUSH}`, handler);
          listeners.delete(pid);
        },
      };
    },

    /**
     * Subscribe to positions-state for frequent P&L updates on specific IDs
     * More granular than position-changed for live profit tracking
     */
    subscribePositionsState(ids, onUpdate) {
      socket.send({
        name: 'sendMessage',
        request_id: `pos_${Date.now()}`,
        msg: { name: METHOD.SUBSCRIBE_POSITIONS, version: '1.0', body: { frequency: 'frequent', ids } },
      });

      const handler = (msg) => onUpdate(normalizePositionState(msg));
      socket.on(`push:${STREAM.POSITIONS_STATE}`, handler);

      return { unsubscribe: () => socket.off(`push:${STREAM.POSITIONS_STATE}`, handler) };
    },
  };
}

function normalizePositionPush(msg) {
  // Handle both direct push and wrapped push frames
  const data = msg?.msg || msg;
  
  return {
    id: data.id || data.position_id || data.order_id || data.external_id,
    orderId: data.order_id || data.id,
    positionId: data.position_id || data.id,
    activeId: Number(data.active_id || data.activeId),
    direction: normalizeDirection(data.direction),
    product: productFromType(data.instrument_type || data.type),
    stake: Number(data.invest || data.buy_amount || data.amount || data.price || 0),
    entryPrice: Number(data.open_quote || data.openPrice || 0),
    currentPrice: Number(data.current_price || data.current_quote || data.quote || data.open_quote || 0),
    profit: Number(data.profit || data.profit_amount || 0),
    status: String(data.status || data.state || '').toLowerCase(),
    openedAt: parseTimestamp(data.open_time || data.created || data.opened_at),
    closedAt: parseTimestamp(data.close_time || data.closed_at || data.expired),
    expiresAt: parseTimestamp(data.expired || data.expiration_time || data.close_time),
    raw: data,
  };
}

function normalizePositionState(msg) {
  // positions-state push format
  const data = msg?.msg || msg;
  return {
    id: data.id,
    currentPrice: Number(data.quote || data.current_price || 0),
    profit: Number(data.profit || 0),
    profitPercent: Number(data.profit_percent || 0),
    status: String(data.status || '').toLowerCase(),
    raw: data,
  };
}

function createTradeReconciler(socket) {
  // Reuse the TradeReconciler class but add history-based fallback
  const { TradeReconciler } = require('../../trade/tradeReconciler');
  const reconciler = new TradeReconciler();
  reconciler.attach(socket);

  return {
    /**
     * Reconcile a trade using WebSocket events (primary) + history API (fallback)
     * 
     * @param {object} intent
     * @param {number} intent.activeId
     * @param {string} intent.direction - 'call' | 'put'
     * @param {number} intent.stake
     * @param {string} [intent.product] - 'turbo'|'binary'|'blitz'|'digital'
     * @param {number} [intent.initiatedAt] - epoch ms
     * @param {number} [intent.maxWaitMs=10000]
     * @returns {Promise<object|null>} Reconciled trade details
     */
    async reconcileWithFallback(intent) {
      // 1. Try WebSocket reconciliation first (fast, real-time)
      const wsResult = await reconciler.reconcileWithRetry({
        ...intent,
        maxWaitMs: Math.min(intent.maxWaitMs || 10000, 5000),
      });
      
      if (wsResult) return { ...wsResult, source: 'websocket' };

      // 2. Fallback: Query history API (get-positions)
      console.log('[Reconciler] WS reconciliation failed, falling back to history API...');
      const historyResult = await this.reconcileFromHistory(intent);
      
      if (historyResult) return { ...historyResult, source: 'history' };

      return null;
    },

    /**
     * Reconcile by querying get-positions history
     */
    async reconcileFromHistory(intent) {
      const { userBalanceId } = intent;
      if (!userBalanceId) return null;

      const reply = await socket.call(METHOD.GET_POSITIONS, {
        user_balance_id: userBalanceId,
        instrument_types: Object.values(INSTRUMENT_TYPE),
        offset: 0,
        limit: 200,
      }, { version: '4.0' });

      const positions = flattenPositions(reply);
      const now = Date.now();
      const startedAt = intent.initiatedAt || now - 30000;

      for (const pos of positions) {
        const summary = summarizeServerTrade(pos);
        if (matchesIntent(intent, summary, { now, alreadyTracked: () => false })) {
          // Check if position is recent enough
          const openedAt = summary.openedAt;
          if (openedAt && openedAt >= startedAt - 5000 && openedAt <= now + 5000) {
            return toRecoveredPlaceReply(summary);
          }
        }
      }

      return null;
    },

    /**
     * Full reconciliation: WS -> History -> Orders
     */
    async fullReconcile(intent) {
      // Try WebSocket
      let result = await this.reconcileWithFallback(intent);
      if (result) return result;

      // Try orders (deferred/pending)
      const { userBalanceId } = intent;
      if (userBalanceId) {
        const ordersReply = await socket.call(METHOD.GET_ORDERS, {
          user_balance_id: userBalanceId,
          kind: 'deferred',
          instrument_types: Object.values(INSTRUMENT_TYPE),
        }, { version: '2.0' });

        const orders = flattenPositions(ordersReply);
        for (const order of orders) {
          const summary = summarizeServerTrade(order);
          if (matchesIntent(intent, summary, { now: Date.now(), alreadyTracked: () => false })) {
            return toRecoveredPlaceReply(summary);
          }
        }
      }

      return null;
    },

    detach() {
      reconciler.detach();
    },
  };
}

function normalizeDirection(value) {
  if (value == null) return null;
  const s = String(value).toLowerCase();
  if (s === 'call' || s === 'buy' || s === '1') return 'call';
  if (s === 'put' || s === 'sell' || s === '-1') return 'put';
  return s;
}

function productFromType(type) {
  if (!type) return null;
  const s = String(type).toLowerCase();
  if (s.includes('blitz')) return 'blitz';
  if (s.includes('turbo')) return 'turbo';
  if (s.includes('digital')) return 'digital';
  if (s.includes('binary')) return 'binary';
  return s;
}

function parseTimestamp(v) {
  if (v == null) return null;
  if (typeof v === 'string' && !Number.isNaN(Number(v))) v = Number(v);
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
}

// Export all modules
module.exports = (socket) => {
  const tradeHistory = createTradeHistory(socket);
  const positionTracker = createPositionTracker(socket);
  const tradeReconciler = createTradeReconciler(socket);
  
  return {
    tradeHistory,
    positionTracker,
    tradeReconciler,
    
    // Direct access to methods
    getTradeHistory: tradeHistory.getTradeHistory,
    getTradeById: tradeHistory.getTradeById,
    getRecentTrades: tradeHistory.getRecentTrades,
    getTradesByDateRange: tradeHistory.getTradesByDateRange,
    getTradeOutcome: tradeHistory.getTradeOutcome,
    getOpenPositions: tradeHistory.getOpenPositions,
    invalidateTradeCache: tradeHistory.invalidateCache,
    subscribePositionChanged: positionTracker.subscribePositionChanged,
    trackPosition: positionTracker.trackPosition,
    subscribePositionsState: positionTracker.subscribePositionsState,
    reconcileWithFallback: tradeReconciler.reconcileWithFallback,
    fullReconcile: tradeReconciler.fullReconcile,
  };
};