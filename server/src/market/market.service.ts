import { BadRequestException, Injectable, ServiceUnavailableException } from "@nestjs/common";
import YahooFinance from "yahoo-finance2";
import type {
  AssetClass,
  CandlePoint,
  CandlesResponse,
  QuoteDto,
  QuotesResponse,
  SymbolSearchResponse,
  SymbolSearchResult,
} from "./market.types";

const QUOTE_TTL_MS = 4_000;
const REQUEST_TIMEOUT_MS = 9_000;

/**
 * Bare crypto tickers users commonly type ("BTC", "eth") map to Yahoo's USD pairs.
 * Only unambiguous crypto-native bases belong here; an equity ticker must never be
 * hijacked into a `-USD` pair.
 */
const CRYPTO_BASES = new Set([
  "BTC", "ETH", "SOL", "XRP", "ADA", "DOGE", "BNB", "AVAX", "LINK", "DOT",
  "MATIC", "POL", "LTC", "BCH", "UNI", "NEAR", "ATOM", "ETC", "FIL", "APT",
  "ARB", "OP", "INJ", "SUI", "TON", "TRX", "SHIB", "LDO", "AAVE", "MKR",
  "GRT", "ALGO", "VET", "ICP", "XLM", "PEPE", "RNDR", "HBAR", "STX", "IMX",
]);

/** Yahoo quoteType values → our coarse asset class; symbol suffix is the fallback. */
export function inferAssetClass(quoteType: string | null | undefined, symbol = ""): AssetClass {
  switch ((quoteType ?? "").toUpperCase()) {
    case "CRYPTOCURRENCY":
      return "crypto";
    case "ETF":
      return "etf";
    case "INDEX":
      return "index";
    case "EQUITY":
      return "stock";
    default:
      // Yahoo crypto pairs are `<BASE>-USD` (or `-USDT`-style quoted pairs).
      if (/(^|-)(USD|USDT|USDC|EUR|BTC|ETH)$/.test(symbol.toUpperCase()) && symbol.includes("-")) {
        return "crypto";
      }
      return "other";
  }
}

/** Minimal shape of yahoo-finance2 we rely on (the package ships much richer types). */
type YahooClient = {
  quote(symbol: string, query?: Record<string, unknown>, options?: { fetchOptions?: RequestInit }): Promise<{
    symbol?: string;
    longName?: string;
    shortName?: string;
    currency?: string;
    marketState?: string;
    regularMarketPrice?: number;
    regularMarketPreviousClose?: number;
    regularMarketOpen?: number;
    regularMarketDayHigh?: number;
    regularMarketDayLow?: number;
    regularMarketVolume?: number;
    regularMarketChange?: number;
    regularMarketChangePercent?: number;
    regularMarketTime?: Date;
    quoteType?: string;
  }>;
  chart(
    symbol: string,
    query: { period1: Date; period2: Date; interval: string },
    options?: { fetchOptions?: RequestInit },
  ): Promise<{
    quotes: Array<{
      date: Date;
      open?: number | null;
      high?: number | null;
      low?: number | null;
      close?: number | null;
      volume?: number | null;
    }>;
  }>;
  search(
    query: string,
    options?: { quotesCount?: number; newsCount?: number },
    requestOptions?: { fetchOptions?: RequestInit },
  ): Promise<{
    quotes?: Array<{
      symbol?: string;
      isYahooFinance?: boolean;
      quoteType?: string;
      shortname?: string;
      longname?: string;
      exchange?: string;
      exchDisp?: string;
      sector?: string;
      industry?: string;
      sectorDisp?: string;
      industryDisp?: string;
    }>;
  }>;
};

type CacheEntry = { at: number; quote: QuoteDto };

export type CandleRange = "1D" | "5D" | "1M" | "3M" | "6M" | "1Y";

const RANGE_SPEC: Record<CandleRange, { lookbackMs: number; interval: string }> = {
  "1D": { lookbackMs: 1 * 24 * 60 * 60 * 1000, interval: "5m" },
  "5D": { lookbackMs: 5 * 24 * 60 * 60 * 1000, interval: "15m" },
  "1M": { lookbackMs: 30 * 24 * 60 * 60 * 1000, interval: "60m" },
  "3M": { lookbackMs: 92 * 24 * 60 * 60 * 1000, interval: "1d" },
  "6M": { lookbackMs: 183 * 24 * 60 * 60 * 1000, interval: "1d" },
  "1Y": { lookbackMs: 366 * 24 * 60 * 60 * 1000, interval: "1d" },
};

@Injectable()
export class MarketService {
  private readonly client: YahooClient;
  private readonly cache = new Map<string, CacheEntry>();

  constructor() {
    const silentLogger = { info() {}, warn() {}, error() {}, debug() {}, dir() {} };
    this.client = new YahooFinance({
      suppressNotices: ["yahooSurvey", "ripHistorical"],
      logger: silentLogger,
    } as never) as unknown as YahooClient;
  }

  /**
   * Normalize user input to a Yahoo symbol. US share classes (BRK.B) become BRK-B;
   * bare unambiguous crypto bases (BTC, eth) become the Yahoo USD pair (BTC-USD).
   */
  normalizeSymbol(input: string): string {
    const symbol = input.trim().toUpperCase();
    if (/^[A-Z0-9]{1,6}\.[AB]$/.test(symbol)) return symbol.replace(".", "-");
    if (!symbol.includes("-") && !symbol.includes(".") && CRYPTO_BASES.has(symbol)) {
      return `${symbol}-USD`;
    }
    return symbol;
  }

  async getQuote(rawSymbol: string, opts: { fresh?: boolean } = {}): Promise<QuoteDto> {
    const symbol = this.normalizeSymbol(rawSymbol);
    const cached = this.cache.get(symbol);
    if (!opts.fresh && cached && Date.now() - cached.at < QUOTE_TTL_MS) return cached.quote;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const raw = await this.client.quote(symbol, {}, { fetchOptions: { signal: controller.signal } });
      const price = num(raw.regularMarketPrice) ?? num(raw.regularMarketPreviousClose);
      if (price === null) throw new Error(`Yahoo returned no valid price for ${symbol} (the symbol may not exist)`);

      const previousClose = num(raw.regularMarketPreviousClose);
      const change = num(raw.regularMarketChange) ?? (previousClose !== null ? price - previousClose : 0);
      const changePercent =
        num(raw.regularMarketChangePercent) ??
        (previousClose ? (change / previousClose) * 100 : 0);

      const quote: QuoteDto = {
        symbol: raw.symbol ?? symbol,
        name: raw.longName ?? raw.shortName ?? symbol,
        currency: raw.currency ?? null,
        price,
        previousClose,
        open: num(raw.regularMarketOpen),
        dayHigh: num(raw.regularMarketDayHigh),
        dayLow: num(raw.regularMarketDayLow),
        volume: num(raw.regularMarketVolume),
        change: round(change),
        changePercent: round(changePercent),
        marketState: raw.marketState ?? null,
        assetClass: inferAssetClass(raw.quoteType, raw.symbol ?? symbol),
        source: "yahoo",
        quotedAt: raw.regularMarketTime ? raw.regularMarketTime.toISOString() : null,
      };
      this.cache.set(symbol, { at: Date.now(), quote });
      return quote;
    } catch (cause) {
      if (cause instanceof ServiceUnavailableException) throw cause;
      const message = cause instanceof Error ? cause.message : String(cause);
      throw new ServiceUnavailableException(`Failed to fetch quote for ${symbol}: ${message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async getQuotes(rawSymbols: string[]): Promise<QuotesResponse> {
    const symbols = [...new Set(rawSymbols.map((s) => this.normalizeSymbol(s)).filter(Boolean))];
    const results = await Promise.allSettled(symbols.map((s) => this.getQuote(s)));
    const quotes: QuoteDto[] = [];
    const errors: QuotesResponse["errors"] = [];
    results.forEach((result, i) => {
      if (result.status === "fulfilled") quotes.push(result.value);
      else errors.push({ symbol: symbols[i] as string, message: errorMessage(result.reason) });
    });
    return { quotes, errors };
  }

  async getCandles(rawSymbol: string, rangeInput?: string): Promise<CandlesResponse> {
    const symbol = this.normalizeSymbol(rawSymbol);
    const range = (rangeInput?.toUpperCase() as CandleRange) in RANGE_SPEC
      ? (rangeInput!.toUpperCase() as CandleRange)
      : "3M";
    const spec = RANGE_SPEC[range];
    const period2 = new Date();
    const period1 = new Date(Date.now() - spec.lookbackMs);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const chart = await this.client.chart(
        symbol,
        { period1, period2, interval: spec.interval },
        { fetchOptions: { signal: controller.signal } },
      );
      const points: CandlePoint[] = [];
      for (const row of chart.quotes ?? []) {
        const { open, high, low, close } = row;
        if (![open, high, low, close].every((v) => typeof v === "number" && Number.isFinite(v))) continue;
        points.push({
          time: Math.floor(row.date.getTime() / 1000),
          open: open as number,
          high: high as number,
          low: low as number,
          close: close as number,
          volume: num(row.volume),
        });
      }
      if (points.length === 0) throw new Error("Yahoo returned no usable candles");
      return { symbol, interval: spec.interval, points };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      throw new ServiceUnavailableException(`Failed to fetch candles for ${symbol}: ${message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Instrument search by ticker, company name or theme keyword (e.g.
   * "semiconductor"). Used by the agent's paper_watchlist tool to resolve and
   * validate candidates. Yahoo's unofficial search endpoint can fail or be
   * rate-limited; callers receive 503 with a readable message in that case.
   */
  async searchSymbols(rawQuery: string, rawLimit?: number): Promise<SymbolSearchResponse> {
    const query = rawQuery.trim();
    if (!query) throw new BadRequestException("query is required");
    const limit = Math.min(20, Math.max(1, Math.floor(Number(rawLimit) || 8)));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const result = await this.client.search(
        query,
        { quotesCount: limit, newsCount: 0 },
        { fetchOptions: { signal: controller.signal } },
      );
      const results: SymbolSearchResult[] = [];
      for (const quote of result.quotes ?? []) {
        // Skip Crunchbase/non-Yahoo entities and entries without a tradable symbol.
        if (quote.isYahooFinance === false || !quote.symbol) continue;
        results.push({
          symbol: this.normalizeSymbol(quote.symbol),
          name: quote.longname ?? quote.shortname ?? quote.symbol,
          exchange: quote.exchDisp ?? quote.exchange ?? null,
          quoteType: quote.quoteType ?? null,
          assetClass: inferAssetClass(quote.quoteType, quote.symbol),
          sector: quote.sectorDisp ?? quote.sector ?? null,
          industry: quote.industryDisp ?? quote.industry ?? null,
        });
      }
      return { query, count: results.length, results };
    } catch (cause) {
      if (cause instanceof BadRequestException) throw cause;
      const message = cause instanceof Error ? cause.message : String(cause);
      throw new ServiceUnavailableException(`Search failed for "${query}": ${message}`);
    } finally {
      clearTimeout(timer);
    }
  }
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function round(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function errorMessage(reason: unknown): string {
  if (reason instanceof Error) return reason.message;
  return String(reason);
}
