import { Injectable, OnModuleInit } from "@nestjs/common";
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

export const INITIAL_CASH = 100_000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS account (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  name          TEXT NOT NULL,
  cash          REAL NOT NULL,
  initial_cash  REAL NOT NULL,
  created_at    TEXT NOT NULL
);

INSERT OR IGNORE INTO account (id, name, cash, initial_cash, created_at)
VALUES (1, 'Paper account', ${INITIAL_CASH}, ${INITIAL_CASH}, datetime('now'));

-- Rename the legacy Chinese seed label on databases created before the English-only UI.
UPDATE account SET name = 'Paper account' WHERE id = 1 AND name = '模拟账户';

CREATE TABLE IF NOT EXISTS orders (
  id              TEXT PRIMARY KEY,
  symbol          TEXT NOT NULL,
  side            TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  type            TEXT NOT NULL CHECK (type IN ('market', 'limit')),
  quantity        REAL NOT NULL CHECK (quantity > 0),
  limit_price     REAL,
  status          TEXT NOT NULL CHECK (status IN ('open', 'filled', 'cancelled', 'rejected')),
  filled_quantity REAL NOT NULL DEFAULT 0,
  avg_fill_price  REAL,
  reject_reason   TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  filled_at       TEXT
);

CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at DESC);

CREATE TABLE IF NOT EXISTS trades (
  id          TEXT PRIMARY KEY,
  order_id    TEXT NOT NULL REFERENCES orders(id),
  symbol      TEXT NOT NULL,
  side        TEXT NOT NULL,
  quantity    REAL NOT NULL,
  price       REAL NOT NULL,
  fee         REAL NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trades_created ON trades(created_at DESC);

CREATE TABLE IF NOT EXISTS positions (
  symbol        TEXT PRIMARY KEY,
  quantity      REAL NOT NULL,
  avg_cost      REAL NOT NULL,
  realized_pnl  REAL NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL
);

-- Human-in-the-loop proposals created by the TradingAgents paper_trade tool.
-- A proposal never moves cash or position until the web UI approves it and
-- TradingService places the real paper order.
CREATE TABLE IF NOT EXISTS agent_proposals (
  id            TEXT PRIMARY KEY,
  session_id    TEXT,
  tool_call_id  TEXT,
  symbol        TEXT NOT NULL,
  side          TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  type          TEXT NOT NULL CHECK (type IN ('market', 'limit')),
  quantity      REAL NOT NULL CHECK (quantity > 0),
  limit_price   REAL,
  rationale     TEXT,
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'approved', 'dismissed', 'expired')),
  order_id      TEXT,
  created_at    TEXT NOT NULL,
  decided_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_proposals_status ON agent_proposals(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_proposals_call ON agent_proposals(tool_call_id);

-- Conditional/trigger orders (stop-loss, take-profit, trailing stop). A row stays
-- 'active' until the matcher observes a crossing, then ConditionalOrdersService
-- places a real market order through TradingService and links it via order_id.
CREATE TABLE IF NOT EXISTS conditional_orders (
  id              TEXT PRIMARY KEY,
  symbol          TEXT NOT NULL,
  side            TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  kind            TEXT NOT NULL CHECK (kind IN ('stop_loss', 'take_profit', 'trailing_stop')),
  trigger_mode    TEXT NOT NULL CHECK (trigger_mode IN ('below', 'above')),
  trigger_price   REAL,
  trailing_pct    REAL,
  peak_price      REAL,
  quantity        REAL NOT NULL CHECK (quantity > 0),
  status          TEXT NOT NULL DEFAULT 'active'
                  CHECK (status IN ('active', 'triggered', 'cancelled', 'failed')),
  order_id        TEXT,
  last_error      TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  triggered_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_conditional_status ON conditional_orders(status, created_at DESC);

-- Phase 10: centralized risk policy + circuit-breaker state (singleton row id=1).
CREATE TABLE IF NOT EXISTS risk_settings (
  id                  INTEGER PRIMARY KEY CHECK (id = 1),
  kill_switch         INTEGER NOT NULL DEFAULT 0,
  automation_enabled  INTEGER NOT NULL DEFAULT 1,
  max_order_notional  REAL NOT NULL DEFAULT 50000,
  max_daily_loss_pct  REAL NOT NULL DEFAULT 10,
  circuit_tripped     INTEGER NOT NULL DEFAULT 0,
  trip_reason         TEXT,
  tripped_at          TEXT,
  day_key             TEXT,
  day_start_equity    REAL,
  last_equity         REAL,
  last_equity_at      TEXT,
  updated_at          TEXT NOT NULL
);

INSERT OR IGNORE INTO risk_settings (id, updated_at)
VALUES (1, datetime('now'));

-- Phase 10: L2 strategy bots (DCA / rebalance) and their run audit history.
CREATE TABLE IF NOT EXISTS automation_strategies (
  id                TEXT PRIMARY KEY,
  kind              TEXT NOT NULL CHECK (kind IN ('dca', 'rebalance')),
  name              TEXT NOT NULL,
  enabled           INTEGER NOT NULL DEFAULT 1,
  run_every_seconds INTEGER NOT NULL,
  params_json       TEXT NOT NULL,
  next_run_at       TEXT NOT NULL,
  last_run_at       TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auto_strat_due ON automation_strategies(enabled, next_run_at);

CREATE TABLE IF NOT EXISTS automation_runs (
  id          TEXT PRIMARY KEY,
  strategy_id TEXT NOT NULL REFERENCES automation_strategies(id),
  trigger     TEXT NOT NULL CHECK (trigger IN ('schedule', 'manual')),
  status      TEXT NOT NULL CHECK (status IN ('success', 'failed', 'skipped')),
  actions_json TEXT,
  summary     TEXT,
  error       TEXT,
  started_at  TEXT NOT NULL,
  finished_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auto_runs_strategy ON automation_runs(strategy_id, started_at DESC);

-- Shared watchlist shown in the web left panel and writable by the agent's
-- paper_watchlist tool. The browser mirrors this table (localStorage is only
-- an offline cache / one-time migration source).
CREATE TABLE IF NOT EXISTS watchlist (
  symbol      TEXT PRIMARY KEY,
  source      TEXT NOT NULL DEFAULT 'manual'
              CHECK (source IN ('seed', 'migration', 'manual', 'agent')),
  created_at  TEXT NOT NULL
);

INSERT OR IGNORE INTO watchlist (symbol, source, created_at) VALUES
  ('AAPL', 'seed', datetime('now')),
  ('MSFT', 'seed', datetime('now')),
  ('NVDA', 'seed', datetime('now')),
  ('TSLA', 'seed', datetime('now')),
  ('SPY',  'seed', datetime('now'));
`;

/**
 * Thin synchronous SQLite wrapper. better-sqlite3 is intentionally exposed directly:
 * the trading service composes its own transactions with db.transaction().
 */
@Injectable()
export class DatabaseService implements OnModuleInit {
  private dbInstance: Database.Database;

  onModuleInit(): void {
    const file = process.env.PAPER_DB ?? join(__dirname, "..", "..", "data", "paper.sqlite");
    mkdirSync(dirname(file), { recursive: true });

    this.dbInstance = new Database(file);
    this.dbInstance.pragma("journal_mode = WAL");
    this.dbInstance.pragma("foreign_keys = ON");
    this.dbInstance.exec(SCHEMA);
  }

  get db(): Database.Database {
    return this.dbInstance;
  }
}
