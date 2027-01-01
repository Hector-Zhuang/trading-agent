export type WatchlistSource = "seed" | "migration" | "manual" | "agent";

export interface WatchlistItem {
  symbol: string;
  source: WatchlistSource;
  createdAt: string;
}

export interface WatchlistRemoveResult {
  symbol: string;
  removed: boolean;
}
