import { Module } from "@nestjs/common";
import { DatabaseModule } from "./db/database.module";
import { MarketModule } from "./market/market.module";
import { TradingModule } from "./trading/trading.module";
import { AgentModule } from "./agent/agent.module";
import { WatchlistModule } from "./watchlist/watchlist.module";
import { MemoryModule } from "./memory/memory.module";
import { RiskModule } from "./risk/risk.module";
import { AutomationModule } from "./automation/automation.module";
import { HealthController } from "./health.controller";

@Module({
  imports: [
    DatabaseModule,
    MarketModule,
    RiskModule,
    TradingModule,
    AutomationModule,
    AgentModule,
    WatchlistModule,
    MemoryModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
