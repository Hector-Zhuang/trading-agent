import { Module } from "@nestjs/common";
import { MarketModule } from "../market/market.module";
import { RiskModule } from "../risk/risk.module";
import { ConditionalOrdersController } from "./conditional-orders.controller";
import { ConditionalOrdersService } from "./conditional-orders.service";
import { MatcherService } from "./matcher.service";
import { RiskMonitorService } from "./risk-monitor.service";
import { TradingController } from "./trading.controller";
import { TradingService } from "./trading.service";

@Module({
  imports: [MarketModule, RiskModule],
  controllers: [TradingController, ConditionalOrdersController],
  providers: [TradingService, MatcherService, ConditionalOrdersService, RiskMonitorService],
  exports: [TradingService, ConditionalOrdersService, RiskModule],
})
export class TradingModule {}
