import { Module } from "@nestjs/common";
import { MarketModule } from "../market/market.module";
import { RiskModule } from "../risk/risk.module";
import { TradingModule } from "../trading/trading.module";
import { AutomationController } from "./automation.controller";
import { AutomationScheduler } from "./automation.scheduler";
import { AutomationService } from "./automation.service";

@Module({
  imports: [MarketModule, RiskModule, TradingModule],
  controllers: [AutomationController],
  providers: [AutomationService, AutomationScheduler],
  exports: [AutomationService],
})
export class AutomationModule {}
