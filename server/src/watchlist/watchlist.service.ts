import { BadRequestException, Injectable } from "@nestjs/common";
import { DatabaseService } from "../db/database.service";
import { MarketService } from "../market/market.service";
import type { WatchlistItem, WatchlistRemoveResult, WatchlistSource } from "./watchlist.types";

interface WatchlistRow {
  symbol: string;
  source: WatchlistSource;
  created_at: string;
}

@Injectable()
export class WatchlistService {
  constructor(
    private readonly database: DatabaseService,
    private readonly market: MarketService,
  ) {}

  private get db() {
    return this.database.db;
  }

  list(): WatchlistItem[] {
    const rows = this.db
      .prepare("SELECT symbol, source, created_at FROM watchlist ORDER BY rowid ASC")
      .all() as WatchlistRow[];
    return rows.map((row) => this.toItem(row));
  }

  /**
   * Add one symbol after validating it against a live Yahoo quote, so typos and
   * delisted tickers fail with 400 instead of producing a dead watchlist row.
   * Re-adding an existing symbol is idempotent and keeps its original source.
   */
  async add(rawSymbol: string, source: WatchlistSource = "manual"): Promise<WatchlistItem> {
    const symbol = this.market.normalizeSymbol(rawSymbol);
    if (!symbol) throw new BadRequestException("symbol is required");

    const existing = this.db.prepare("SELECT symbol, source, created_at FROM watchlist WHERE symbol = ?").get(symbol) as
      | WatchlistRow
      | undefined;
    if (existing) return this.toItem(existing);

    try {
      await this.market.getQuote(symbol);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new BadRequestException(`Cannot add ${symbol} to the watchlist: ${reason}`);
    }

    this.db
      .prepare("INSERT INTO watchlist (symbol, source, created_at) VALUES (?, ?, datetime('now'))")
      .run(symbol, source);
    const row = this.db.prepare("SELECT symbol, source, created_at FROM watchlist WHERE symbol = ?").get(symbol) as WatchlistRow;
    return this.toItem(row);
  }

  /**
   * Merge symbols from the browser's pre-server localStorage cache. Best-effort:
   * entries are normalized and inserted if absent, but never trigger quote calls.
   */
  addMany(rawSymbols: string[], source: WatchlistSource = "migration"): WatchlistItem[] {
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO watchlist (symbol, source, created_at) VALUES (?, ?, datetime('now'))",
    );
    const tx = this.db.transaction((symbols: string[]) => {
      for (const raw of symbols) {
        const symbol = this.market.normalizeSymbol(raw);
        if (symbol) insert.run(symbol, source);
      }
    });
    tx(rawSymbols);
    return this.list();
  }

  remove(rawSymbol: string): WatchlistRemoveResult {
    const symbol = this.market.normalizeSymbol(rawSymbol);
    const info = this.db.prepare("DELETE FROM watchlist WHERE symbol = ?").run(symbol);
    return { symbol, removed: info.changes > 0 };
  }

  private toItem(row: WatchlistRow): WatchlistItem {
    return { symbol: row.symbol, source: row.source, createdAt: row.created_at };
  }
}
