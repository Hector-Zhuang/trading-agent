import { Controller, Get, Param, Query } from "@nestjs/common";
import { MarketService } from "./market.service";
import type { CandlesResponse, QuoteDto, QuotesResponse, SymbolSearchResponse } from "./market.types";

@Controller("market")
export class MarketController {
  constructor(private readonly market: MarketService) {}

  @Get("search")
  search(@Query("q") query?: string, @Query("limit") limit?: string): Promise<SymbolSearchResponse> {
    return this.market.searchSymbols(query ?? "", limit ? Number(limit) : undefined);
  }

  @Get("quote/:symbol")
  quote(@Param("symbol") symbol: string): Promise<QuoteDto> {
    return this.market.getQuote(symbol);
  }

  @Get("quotes")
  quotes(@Query("symbols") symbols?: string): Promise<QuotesResponse> {
    const list = (symbols ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return this.market.getQuotes(list);
  }

  @Get("candles/:symbol")
  candles(@Param("symbol") symbol: string, @Query("range") range?: string): Promise<CandlesResponse> {
    return this.market.getCandles(symbol, range);
  }
}
