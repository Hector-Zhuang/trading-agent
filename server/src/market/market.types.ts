export type AssetClass = "crypto" | "stock" | "etf" | "index" | "other";

export interface QuoteDto {
  symbol: string;
  name: string;
  currency: string | null;
  price: number;
  previousClose: number | null;
  open: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  volume: number | null;
  change: number;
  changePercent: number;
  marketState: string | null;
  assetClass: AssetClass;
  source: "yahoo";
  quotedAt: string | null;
}

export interface QuoteError {
  symbol: string;
  message: string;
}

export interface QuotesResponse {
  quotes: QuoteDto[];
  errors: QuoteError[];
}

export interface CandlePoint {
  time: number; // unix seconds, required by lightweight-charts
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
}

export interface CandlesResponse {
  symbol: string;
  interval: string;
  points: CandlePoint[];
}

export interface SymbolSearchResult {
  symbol: string;
  name: string;
  exchange: string | null;
  quoteType: string | null;
  assetClass: AssetClass;
  sector: string | null;
  industry: string | null;
}

export interface SymbolSearchResponse {
  query: string;
  count: number;
  results: SymbolSearchResult[];
}
