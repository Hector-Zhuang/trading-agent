import { Module } from "@nestjs/common";
import { DatabaseModule } from "../db/database.module";
import { MarketModule } from "../market/market.module";
import { WatchlistController } from "./watchlist.controller";
import { WatchlistService } from "./watchlist.service";

@Module({
  imports: [DatabaseModule, MarketModule],
  controllers: [WatchlistController],
  providers: [WatchlistService],
  exports: [WatchlistService],
})
export class WatchlistModule {}
