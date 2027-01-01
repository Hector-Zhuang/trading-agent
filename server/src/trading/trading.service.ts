import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { DatabaseService } from "../db/database.service";
import { MarketService } from "../market/market.service";
import { RiskService } from "../risk/risk.service";
import type { OrderOrigin } from "../risk/risk.models";
import { CreateOrderDto } from "./dto/create-order.dto";
import type {
  AccountDto,
  AccountRow,
  OrderDto,
  OrderRow,
  PositionDto,
  PositionRow,
  TradeDto,
  TradeRow,
} from "./trading.models";

const QTY_EPS = 1e-8;

function nowIso(): string {
  return new Date().toISOString();
}

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${randomUUID().replaceAll("-", "").slice(0, 8)}`;
}

function roundQty(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}

/**
 * Crypto pairs quote in fine units (e.g. SHIB at 0.00001); equities/funds use
 * 4 decimal prices. The symbol suffix is the durable signal because positions
 * and historical orders are re-valued without a stored asset class.
 */
function isCryptoSymbol(symbol: string): boolean {
  return /-[A-Z0-9]{2,}$/.test(symbol) && /-(USD|USDT|USDC|EUR|BTC|ETH)$/.test(symbol);
}

function roundPriceFor(symbol: string, value: number): number {
  return isCryptoSymbol(symbol) ? round8(value) : round4(value);
}

/** Asset-aware price rounding shared by conditional orders and the book. */
export const roundAssetPrice = roundPriceFor;

@Injectable()
export class TradingService {
  constructor(
    private readonly db: DatabaseService,
    private readonly market: MarketService,
    private readonly risk: RiskService,
  ) {}

  // ---------------------------------------------------------------- account

  getAccountRow(): AccountRow {
    const row = this.db.db.prepare("SELECT * FROM account WHERE id = 1").get() as AccountRow | undefined;
    if (!row) throw new NotFoundException("Paper account not found");
    return row;
  }

  async getAccount(): Promise<AccountDto> {
    const row = this.getAccountRow();
    const positions = this.listPositionRows().filter((p) => p.quantity > QTY_EPS);
    const { lastPrices, missing } = await this.priceMap(positions.map((p) => p.symbol));

    let marketValue = 0;
    let unrealizedPnl = 0;
    let realizedPnl = 0;
    for (const p of positions) {
      const last = lastPrices.get(p.symbol) ?? p.avg_cost;
      marketValue += p.quantity * last;
      unrealizedPnl += p.quantity * (last - p.avg_cost);
      realizedPnl += p.realized_pnl;
    }

    const equity = row.cash + marketValue;
    const costBasis = marketValue - unrealizedPnl;
    const unrealizedPnlPercent = costBasis > 0 ? (unrealizedPnl / costBasis) * 100 : 0;

    return {
      id: row.id,
      name: row.name,
      cash: round2(row.cash),
      initialCash: row.initial_cash,
      marketValue: round2(marketValue),
      equity: round2(equity),
      unrealizedPnl: round2(unrealizedPnl),
      unrealizedPnlPercent: round2(unrealizedPnlPercent),
      realizedPnl: round2(realizedPnl),
      missingQuotes: missing,
      createdAt: row.created_at,
    };
  }

  // --------------------------------------------------------------- positions

  listPositionRows(): PositionRow[] {
    return this.db.db.prepare("SELECT * FROM positions ORDER BY symbol ASC").all() as PositionRow[];
  }

  getPositionRow(symbol: string): PositionRow | undefined {
    return this.db.db.prepare("SELECT * FROM positions WHERE symbol = ?").get(symbol) as
      | PositionRow
      | undefined;
  }

  async listPositions(): Promise<PositionDto[]> {
    const rows = this.listPositionRows().filter((p) => p.quantity > QTY_EPS);
    if (rows.length === 0) return [];

    const { lastPrices } = await this.priceMap(rows.map((p) => p.symbol));
    const valued = rows.map((p) => {
      const lastPrice = lastPrices.get(p.symbol) ?? p.avg_cost;
      const marketValue = p.quantity * lastPrice;
      const unrealizedPnl = p.quantity * (lastPrice - p.avg_cost);
      const unrealizedPnlPercent = p.avg_cost > 0 ? ((lastPrice - p.avg_cost) / p.avg_cost) * 100 : 0;
      return {
        symbol: p.symbol,
        quantity: roundQty(p.quantity),
        avgCost: roundPriceFor(p.symbol, p.avg_cost),
        lastPrice: roundPriceFor(p.symbol, lastPrice),
        marketValue: round2(marketValue),
        unrealizedPnl: round2(unrealizedPnl),
        unrealizedPnlPercent: round2(unrealizedPnlPercent),
        weight: 0,
      };
    });

    const totalValue = valued.reduce((sum, p) => sum + p.marketValue, 0);
    for (const p of valued) p.weight = totalValue > 0 ? round2((p.marketValue / totalValue) * 100) : 0;
    return valued;
  }

  // ------------------------------------------------------------------ orders

  async createOrder(
    input: CreateOrderDto,
    context: { origin?: OrderOrigin } = {},
  ): Promise<OrderDto> {
    const origin: OrderOrigin = context.origin ?? "manual";
    const symbol = this.market.normalizeSymbol(input.symbol);
    const side = input.side;
    const type = input.type;
    const quantity = roundQty(input.quantity);
    if (!(quantity > 0)) throw new BadRequestException("Quantity must be greater than 0");

    let limitPrice: number | null = null;
    if (type === "limit") {
      if (typeof input.limitPrice !== "number" || !(input.limitPrice > 0)) {
        throw new BadRequestException("Limit orders require a limitPrice greater than 0");
      }
      limitPrice = roundPriceFor(symbol, input.limitPrice);
    }

    // The latest quote is the paper matching price for market orders and the trigger for limits.
    const quote = await this.market.getQuote(symbol);
    const referencePrice = quote.price;

    // Centralized pre-trade gates: kill switch, daily-loss circuit, automation
    // switch and per-order notional limit. Runs before any state is written.
    const gatePrice = type === "limit" ? (limitPrice as number) : referencePrice;
    this.risk.assertOrderAllowed({ origin, notional: gatePrice * quantity });

    const account = this.getAccountRow();
    if (side === "buy") {
      const estimated = (type === "limit" ? (limitPrice as number) : referencePrice) * quantity;
      if (account.cash + QTY_EPS < estimated) {
        throw new BadRequestException(
          `Insufficient cash: estimated ${estimated.toFixed(2)}, available cash ${account.cash.toFixed(2)}`,
        );
      }
    } else {
      const position = this.getPositionRow(symbol);
      if (!position || position.quantity + QTY_EPS < quantity) {
        throw new BadRequestException(
          `Insufficient position: ${symbol} sellable ${position ? roundQty(position.quantity) : 0}, sell order ${quantity}`,
        );
      }
    }

    const marketable =
      type === "market" ||
      (side === "buy" ? referencePrice <= (limitPrice as number) : referencePrice >= (limitPrice as number));

    const id = newId("ord");
    const ts = nowIso();

    if (!marketable) {
      this.db.db
        .prepare(
          `INSERT INTO orders
            (id, symbol, side, type, quantity, limit_price, status, filled_quantity, avg_fill_price,
             reject_reason, created_at, updated_at, filled_at)
           VALUES (?, ?, ?, ?, ?, ?, 'open', 0, NULL, NULL, ?, ?, NULL)`,
        )
        .run(id, symbol, side, type, quantity, limitPrice, ts, ts);
      return this.getOrder(id);
    }

    const fillPrice = roundPriceFor(symbol, referencePrice);
    const fill = this.db.db.transaction(() => {
      this.db.db
        .prepare(
          `INSERT INTO orders
            (id, symbol, side, type, quantity, limit_price, status, filled_quantity, avg_fill_price,
             reject_reason, created_at, updated_at, filled_at)
           VALUES (?, ?, ?, ?, ?, ?, 'filled', ?, ?, NULL, ?, ?, ?)`,
        )
        .run(id, symbol, side, type, quantity, limitPrice, quantity, fillPrice, ts, ts, ts);
      this.applyFill(id, symbol, side, quantity, fillPrice, 0, ts);
    });
    fill();

    return this.getOrder(id);
  }

  listOrders(status?: string): OrderDto[] {
    const rows = status
      ? (this.db.db
          .prepare("SELECT * FROM orders WHERE status = ? ORDER BY created_at DESC LIMIT 200")
          .all(status) as OrderRow[])
      : (this.db.db
          .prepare("SELECT * FROM orders ORDER BY created_at DESC LIMIT 200")
          .all() as OrderRow[]);
    return rows.map(toOrderDto);
  }

  getOrder(id: string): OrderDto {
    const row = this.getOrderRow(id);
    if (!row) throw new NotFoundException(`Order not found: ${id}`);
    return toOrderDto(row);
  }

  getOrderRow(id: string): OrderRow | undefined {
    return this.db.db.prepare("SELECT * FROM orders WHERE id = ?").get(id) as OrderRow | undefined;
  }

  cancelOrder(id: string): OrderDto {
    const order = this.getOrderRow(id);
    if (!order) throw new NotFoundException(`Order not found: ${id}`);
    if (order.status !== "open") throw new BadRequestException(`Only open orders can be cancelled; current status: ${order.status}`);

    const ts = nowIso();
    this.db.db
      .prepare("UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'open'")
      .run(ts, id);
    return this.getOrder(id);
  }

  // ------------------------------------------------------------ matching

  /** Called by the interval matcher; also safe to invoke manually. */
  async matchOpenOrders(): Promise<number> {
    const open = this.db.db
      .prepare("SELECT * FROM orders WHERE status = 'open' ORDER BY created_at ASC")
      .all() as OrderRow[];
    let filled = 0;

    for (const order of open) {
      try {
        const quote = await this.market.getQuote(order.symbol);
        const trigger = order.limit_price as number;
        const marketable =
          order.side === "buy" ? quote.price <= trigger : quote.price >= trigger;
        if (!marketable) continue;

        const ts = nowIso();
        const fillTx = this.db.db.transaction(() => {
          // Re-read inside the transaction so a duplicate tick cannot double-fill.
          const fresh = this.getOrderRow(order.id);
          if (!fresh || fresh.status !== "open") return;
          this.db.db
            .prepare(
              `UPDATE orders
                 SET status = 'filled', filled_quantity = quantity, avg_fill_price = ?,
                     updated_at = ?, filled_at = ?
               WHERE id = ? AND status = 'open'`,
            )
            .run(quote.price, ts, ts, order.id);
          this.applyFill(order.id, order.symbol, order.side, order.quantity, quote.price, 0, ts);
        });
        fillTx();
        filled += 1;
      } catch (cause) {
        // One un-fetchable symbol must not stop matching the rest of the book.
        // eslint-disable-next-line no-console
        console.warn(`[matcher] order ${order.id} (${order.symbol}) skipped:`, causeMessage(cause));
      }
    }
    return filled;
  }

  // ------------------------------------------------------------------ trades

  listTrades(): TradeDto[] {
    const rows = this.db.db
      .prepare("SELECT * FROM trades ORDER BY created_at DESC LIMIT 200")
      .all() as TradeRow[];
    return rows.map(toTradeDto);
  }

  // ------------------------------------------------------------------ reset

  resetAccount(): AccountDto {
    const reset = this.db.db.transaction(() => {
      this.db.db.exec(`
        DELETE FROM trades;
        DELETE FROM orders;
        DELETE FROM positions;
        UPDATE account SET cash = initial_cash WHERE id = 1;
      `);
    });
    reset();
    // Reset is synchronous; return a snapshot with zeroed valuations without awaiting quotes.
    const row = this.getAccountRow();
    return {
      id: row.id,
      name: row.name,
      cash: row.initial_cash,
      initialCash: row.initial_cash,
      marketValue: 0,
      equity: row.initial_cash,
      unrealizedPnl: 0,
      unrealizedPnlPercent: 0,
      realizedPnl: 0,
      missingQuotes: [],
      createdAt: row.created_at,
    };
  }

  // ------------------------------------------------------------- internals

  /**
   * Apply one fill against cash and positions. MUST run inside a SQLite transaction
   * together with the order update/insert.
   */
  private applyFill(
    orderId: string,
    symbol: string,
    side: "buy" | "sell",
    quantity: number,
    price: number,
    fee: number,
    ts: string,
  ): void {
    const gross = round2(price * quantity);

    this.db.db
      .prepare(
        `INSERT INTO trades (id, order_id, symbol, side, quantity, price, fee, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(newId("trd"), orderId, symbol, side, quantity, price, fee, ts);

    if (side === "buy") {
      this.db.db.prepare("UPDATE account SET cash = cash - ? - ? WHERE id = 1").run(gross, fee);

      const position = this.getPositionRow(symbol);
      if (position && position.quantity > QTY_EPS) {
        const newQuantity = roundQty(position.quantity + quantity);
        const avgCost = (position.quantity * position.avg_cost + gross + fee) / newQuantity;
        this.db.db
          .prepare("UPDATE positions SET quantity = ?, avg_cost = ?, updated_at = ? WHERE symbol = ?")
          .run(newQuantity, roundPriceFor(symbol, avgCost), ts, symbol);
      } else {
        const avgCost = (gross + fee) / quantity;
        this.db.db
          .prepare(
            `INSERT INTO positions (symbol, quantity, avg_cost, realized_pnl, updated_at)
             VALUES (?, ?, ?, 0, ?)`,
          )
          .run(symbol, quantity, roundPriceFor(symbol, avgCost), ts);
      }
      return;
    }

    // sell
    const position = this.getPositionRow(symbol);
    if (!position || position.quantity + QTY_EPS < quantity) {
      throw new BadRequestException(`Matching failed: insufficient ${symbol} position`);
    }
    this.db.db.prepare("UPDATE account SET cash = cash + ? - ? WHERE id = 1").run(gross, fee);

    const realizedPnl = (price - position.avg_cost) * quantity - fee;
    const remaining = roundQty(position.quantity - quantity);
    if (remaining <= QTY_EPS) {
      // Keep the closed row (quantity 0) so cumulative realized PnL survives until reset.
      this.db.db
        .prepare("UPDATE positions SET quantity = 0, realized_pnl = realized_pnl + ?, updated_at = ? WHERE symbol = ?")
        .run(round2(realizedPnl), ts, symbol);
    } else {
      this.db.db
        .prepare(
          "UPDATE positions SET quantity = ?, realized_pnl = realized_pnl + ?, updated_at = ? WHERE symbol = ?",
        )
        .run(remaining, round2(realizedPnl), ts, symbol);
    }
  }

  private async priceMap(symbols: string[]): Promise<{ prices: Map<string, number>; lastPrices: Map<string, number>; missing: string[] }> {
    const unique = [...new Set(symbols)];
    if (unique.length === 0) return { prices: new Map(), lastPrices: new Map(), missing: [] };
    const response = await this.market.getQuotes(unique);
    const lastPrices = new Map<string, number>();
    for (const q of response.quotes) lastPrices.set(q.symbol, q.price);
    return { prices: lastPrices, lastPrices, missing: response.errors.map((e) => e.symbol) };
  }
}

function toOrderDto(row: OrderRow): OrderDto {
  return {
    id: row.id,
    symbol: row.symbol,
    side: row.side,
    type: row.type,
    quantity: row.quantity,
    limitPrice: row.limit_price,
    status: row.status,
    filledQuantity: row.filled_quantity,
    avgFillPrice: row.avg_fill_price,
    rejectReason: row.reject_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    filledAt: row.filled_at,
  };
}

function toTradeDto(row: TradeRow): TradeDto {
  return {
    id: row.id,
    orderId: row.order_id,
    symbol: row.symbol,
    side: row.side,
    quantity: row.quantity,
    price: row.price,
    fee: row.fee,
    createdAt: row.created_at,
  };
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function round4(value: number): number {
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}

function round8(value: number): number {
  return Math.round((value + Number.EPSILON) * 1e8) / 1e8;
}

function causeMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
