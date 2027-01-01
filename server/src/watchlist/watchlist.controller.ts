import { Body, Controller, Delete, Get, Param, Post } from "@nestjs/common";
import { AddWatchlistDto, BulkWatchlistDto } from "./dto/watchlist.dto";
import { WatchlistService } from "./watchlist.service";
import type { WatchlistItem, WatchlistRemoveResult } from "./watchlist.types";

@Controller("watchlist")
export class WatchlistController {
  constructor(private readonly watchlist: WatchlistService) {}

  @Get()
  list(): WatchlistItem[] {
    return this.watchlist.list();
  }

  @Post()
  add(@Body() dto: AddWatchlistDto): Promise<WatchlistItem> {
    return this.watchlist.add(dto.symbol, dto.source ?? "manual");
  }

  @Post("bulk")
  bulk(@Body() dto: BulkWatchlistDto): WatchlistItem[] {
    return this.watchlist.addMany(dto.symbols, dto.source ?? "migration");
  }

  @Delete(":symbol")
  remove(@Param("symbol") symbol: string): WatchlistRemoveResult {
    return this.watchlist.remove(symbol);
  }
}
