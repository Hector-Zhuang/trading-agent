import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { DatabaseService } from "../db/database.service";
import { MarketService } from "../market/market.service";
import { CreateOrderDto } from "./dto/create-order.dto";
import { CreateConditionalOrderDto } from "./dto/create-conditional-order.dto";
import { roundAssetPrice, TradingService } from "./trading.service";
import type {
  ConditionalOrderDto,
  ConditionalOrderRow,
  ConditionalStatus,
} from "./trading.models";

const QTY_EPS = 1e-8;

function nowIso(): string {
  return new Date().toISOString();
}

function newId(): string {
  return `cnd_${Date.now().toString(36)}${randomUUID().replaceAll("-", "").slice(0, 8)}`;
}

function roundQty(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}

function round4(value: number): number {
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}

function toDto(row: ConditionalOrderRow): ConditionalOrderDto {
  return {
    id: row.id,
    symbol: row.symbol,
    side: row.side,
    kind: row.kind,
    triggerMode: row.trigger_mode,
    triggerPrice: row.trigger_price,
    trailingPct: row.trailing_pct,
    peakPrice: row.peak_price,
    quantity: row.quantity,
    status: row.status,
    orderId: row.order_id,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    triggeredAt: row.triggered_at,
  };
}

/**
 * Conditional exit rules (stop-loss / take-profit / trailing stop). The service
 * owns their lifecycle and polling evaluation; the actual fill always goes
 * through TradingService.createOrder so cash/position checks, transactions and
 * the trades ledger stay on the single execution path.
 */
@Injectable()
export class ConditionalOrdersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly market: MarketService,
    private readonly trading: TradingService,
  ) {}

  async create(input: CreateConditionalOrderDto): Promise<ConditionalOrderDto> {
    const kind = input.kind;
    const symbol = this.market.normalizeSymbol(input.symbol);
    const quantity = roundQty(input.quantity);
    if (!(quantity > 0)) throw new BadRequestException("Quantity must be greater than 0");

    // Phase 1 rules are sell-side exits against an existing position.
    const position = this.db.db
      .prepare("SELECT quantity FROM positions WHERE symbol = ?")
      .get(symbol) as { quantity: number } | undefined;
    if (!position || position.quantity + QTY_EPS < quantity) {
      throw new BadRequestException(
        `Insufficient position: ${symbol} sellable ${position ? roundQty(position.quantity) : 0}, conditional size ${quantity}`,
      );
    }

    let triggerMode: "below" | "above";
    let triggerPrice: number | null = null;
    let trailingPct: number | null = null;
    let peakPrice: number | null = null;

    if (kind === "stop_loss") {
      if (typeof input.triggerPrice !== "number" || !(input.triggerPrice > 0)) {
        throw new BadRequestException("Stop-loss rules require a triggerPrice greater than 0");
      }
      triggerMode = "below";
      triggerPrice = roundAssetPrice(symbol, input.triggerPrice);
    } else if (kind === "take_profit") {
      if (typeof input.triggerPrice !== "number" || !(input.triggerPrice > 0)) {
        throw new BadRequestException("Take-profit rules require a triggerPrice greater than 0");
      }
      triggerMode = "above";
      triggerPrice = roundAssetPrice(symbol, input.triggerPrice);
    } else {
      const pct = input.trailingPct;
      if (typeof pct !== "number" || !(pct > 0 && pct < 100)) {
        throw new BadRequestException("Trailing stops require a trailingPct between 0 and 100");
      }
      trailingPct = round4(pct);
      triggerMode = "below";
      // Seed the peak and derived stop from the live quote so the rule is evaluable immediately.
      const quote = await this.market.getQuote(symbol);
      peakPrice = roundAssetPrice(symbol, quote.price);
      triggerPrice = roundAssetPrice(symbol, peakPrice * (1 - trailingPct / 100));
    }

    const id = newId();
    const ts = nowIso();
    this.db.db
      .prepare(
        `INSERT INTO conditional_orders
          (id, symbol, side, kind, trigger_mode, trigger_price, trailing_pct, peak_price,
           quantity, status, order_id, last_error, created_at, updated_at, triggered_at)
         VALUES (?, ?, 'sell', ?, ?, ?, ?, ?, ?, 'active', NULL, NULL, ?, ?, NULL)`,
      )
      .run(
        id,
        symbol,
        kind,
        triggerMode,
        triggerPrice,
        trailingPct,
        peakPrice,
        quantity,
        ts,
        ts,
      );

    return this.get(id);
  }

  list(status?: ConditionalStatus): ConditionalOrderDto[] {
    const rows = status
      ? (this.db.db
          .prepare("SELECT * FROM conditional_orders WHERE status = ? ORDER BY created_at DESC LIMIT 200")
          .all(status) as ConditionalOrderRow[])
      : (this.db.db
          .prepare("SELECT * FROM conditional_orders ORDER BY created_at DESC LIMIT 200")
          .all() as ConditionalOrderRow[]);
    return rows.map(toDto);
  }

  get(id: string): ConditionalOrderDto {
    const row = this.db.db
      .prepare("SELECT * FROM conditional_orders WHERE id = ?")
      .get(id) as ConditionalOrderRow | undefined;
    if (!row) throw new NotFoundException(`Conditional order not found: ${id}`);
    return toDto(row);
  }

  cancel(id: string): ConditionalOrderDto {
    const rule = this.get(id);
    if (rule.status !== "active") {
      throw new BadRequestException(`Only active conditional orders can be cancelled; current status: ${rule.status}`);
    }
    const ts = nowIso();
    this.db.db
      .prepare(
        "UPDATE conditional_orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'active'",
      )
      .run(ts, id);
    return this.get(id);
  }

  /**
   * Evaluate all active rules against the latest quotes. Called by the matcher
   * interval; safe to invoke manually. One failing symbol/rule never blocks others.
   */
  async tick(): Promise<number> {
    const active = this.db.db
      .prepare("SELECT * FROM conditional_orders WHERE status = 'active' ORDER BY created_at ASC")
      .all() as ConditionalOrderRow[];

    let fired = 0;
    for (const row of active) {
      try {
        const quote = await this.market.getQuote(row.symbol);
        const price = quote.price;

        let triggerPrice = row.trigger_price;
        let peakPrice = row.peak_price;

        if (row.kind === "trailing_stop" && row.trailing_pct !== null) {
          const nextPeak = peakPrice === null ? price : Math.max(peakPrice, price);
          peakPrice = roundAssetPrice(row.symbol, nextPeak);
          triggerPrice = roundAssetPrice(row.symbol, peakPrice * (1 - row.trailing_pct / 100));
          if (peakPrice !== row.peak_price || triggerPrice !== row.trigger_price) {
            this.db.db
              .prepare(
                "UPDATE conditional_orders SET peak_price = ?, trigger_price = ?, updated_at = ? WHERE id = ? AND status = 'active'",
              )
              .run(peakPrice, triggerPrice, nowIso(), row.id);
          }
        }

        if (triggerPrice === null) continue;
        const hit =
          row.trigger_mode === "below" ? price <= triggerPrice : price >= triggerPrice;
        if (!hit) continue;

        const ts = nowIso();
        // Claim inside a conditional update so overlapping ticks cannot double-fire.
        const claim = this.db.db
          .prepare(
            `UPDATE conditional_orders
               SET status = 'triggered', trigger_price = ?, peak_price = ?,
                   updated_at = ?, triggered_at = ?
             WHERE id = ? AND status = 'active'`,
          )
          .run(triggerPrice, peakPrice, ts, ts, row.id);
        if (claim.changes === 0) continue;

        try {
          const orderInput = Object.assign(new CreateOrderDto(), {
            symbol: row.symbol,
            side: row.side,
            type: "market" as const,
            quantity: row.quantity,
          });
          const order = await this.trading.createOrder(orderInput, { origin: "conditional" });
          this.db.db
            .prepare("UPDATE conditional_orders SET order_id = ? WHERE id = ?")
            .run(order.id, row.id);
          fired += 1;
        } catch (cause) {
          // The claim already happened; record why the execution path rejected it.
          this.db.db
            .prepare("UPDATE conditional_orders SET status = 'failed', last_error = ? WHERE id = ?")
            .run(causeMessage(cause), row.id);
        }
      } catch (cause) {
        // Quote fetch / evaluation failure is transient — leave the rule active for the next tick.
        // eslint-disable-next-line no-console
        console.warn(`[conditional] rule ${row.id} (${row.symbol}) skipped:`, causeMessage(cause));
      }
    }
    return fired;
  }
}

function causeMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
