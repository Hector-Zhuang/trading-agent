import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { RiskService } from "../risk/risk.service";
import { TradingService } from "./trading.service";

const MONITOR_INTERVAL_MS = Number(process.env.RISK_MONITOR_INTERVAL_MS ?? 15_000);

/**
 * Periodically samples total paper equity and feeds it to RiskService, which
 * maintains the UTC-day baseline and trips the daily-loss circuit. Kept in the
 * Trading module because equity valuation lives in TradingService.
 */
@Injectable()
export class RiskMonitorService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly trading: TradingService,
    private readonly risk: RiskService,
  ) {}

  onModuleInit(): void {
    // One delayed first sample so the baseline settles after startup quotes.
    setTimeout(() => void this.sample(), 2_500);
    this.timer = setInterval(() => void this.sample(), MONITOR_INTERVAL_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async sample(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const account = await this.trading.getAccount();
      this.risk.noteEquity(account.equity);
    } catch (cause) {
      // eslint-disable-next-line no-console
      console.warn("[risk-monitor] equity sample failed:", cause instanceof Error ? cause.message : String(cause));
    } finally {
      this.running = false;
    }
  }
}
