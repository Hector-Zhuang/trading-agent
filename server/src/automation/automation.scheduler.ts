import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { AutomationService } from "./automation.service";

const TICK_INTERVAL_MS = Number(process.env.STRATEGY_TICK_MS ?? 5_000);

/**
 * Polls for due strategies and delegates execution to AutomationService.
 * Due-row claiming + an in-service running set prevent overlapping runs.
 */
@Injectable()
export class AutomationScheduler implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(private readonly automation: AutomationService) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.tick();
    }, TICK_INTERVAL_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.automation.tickDue();
    } catch (cause) {
      // eslint-disable-next-line no-console
      console.warn("[automation-scheduler] tick failed:", cause instanceof Error ? cause.message : String(cause));
    } finally {
      this.running = false;
    }
  }
}
