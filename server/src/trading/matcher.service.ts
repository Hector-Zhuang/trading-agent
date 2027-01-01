import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { ConditionalOrdersService } from "./conditional-orders.service";
import { TradingService } from "./trading.service";

const MATCH_INTERVAL_MS = 5_000;

/**
 * Polls open limit orders and active conditional rules every interval. Limit
 * orders fill when marketable against the latest Yahoo quote; conditional rules
 * (stop-loss / take-profit / trailing stop) place market exits on crossing.
 * The matching logic (including the re-read guard) lives in the services so it
 * can also be triggered manually/tested.
 */
@Injectable()
export class MatcherService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly trading: TradingService,
    private readonly conditionals: ConditionalOrdersService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.tick();
    }, MATCH_INTERVAL_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.trading.matchOpenOrders();
      await this.conditionals.tick();
    } catch (cause) {
      // eslint-disable-next-line no-console
      console.warn("[matcher] tick failed:", cause instanceof Error ? cause.message : String(cause));
    } finally {
      this.running = false;
    }
  }
}
