import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type {
  Account,
  ConditionalOrder,
  CreateConditionalOrderPayload,
  Order,
  Position,
  Quote,
  Trade,
} from "../types";
import { Watchlist } from "../components/Watchlist";
import { ChartPanel } from "../components/ChartPanel";
import { OrderTicket } from "../components/OrderTicket";
import { BottomPanel } from "../components/BottomPanel";
import AgentPanel from "../agent/AgentView";
import { RiskBar } from "../risk/RiskBar";
import { AutomationPanel } from "../automation/AutomationPanel";
import { fmtMoney, fmtPercent, fmtSignedMoney, pnlClass } from "../format";

const DEFAULT_WATCH = ["AAPL", "MSFT", "NVDA", "TSLA", "SPY"];
const WATCH_KEY = "paper-trading.watchlist.v1";
const AGENT_OPEN_KEY = "paper-trading.agent-open.v1";
const QUOTE_INTERVAL_MS = 4_000;
const BOOK_INTERVAL_MS = 3_000;
// The agent can add symbols through the server while this page is open; poll
// the shared watchlist so those additions appear without a manual refresh.
const WATCHLIST_SYNC_INTERVAL_MS = 4_000;

interface Toast {
  id: number;
  kind: "success" | "error";
  text: string;
}

function loadWatchlist(): string[] {
  try {
    const raw = localStorage.getItem(WATCH_KEY);
    if (!raw) return DEFAULT_WATCH;
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.every((s) => typeof s === "string")) return parsed;
    return DEFAULT_WATCH;
  } catch {
    return DEFAULT_WATCH;
  }
}

export default function TradePage() {
  const [watchlist, setWatchlist] = useState<string[]>(loadWatchlist);
  const [activeSymbol, setActiveSymbol] = useState<string>(() => loadWatchlist()[0] ?? "AAPL");
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [account, setAccount] = useState<Account | null>(null);
  const [positions, setPositions] = useState<Position[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [conditionals, setConditionals] = useState<ConditionalOrder[]>([]);
  const [backendOk, setBackendOk] = useState<boolean>(true);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancellingConditionalId, setCancellingConditionalId] = useState<string | null>(null);
  const [agentOpen, setAgentOpen] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem(AGENT_OPEN_KEY);
      if (stored !== null) return stored === "1";
    } catch {
      // storage unavailable — fall through to the viewport default
    }
    return typeof window !== "undefined" ? window.matchMedia("(min-width: 1281px)").matches : true;
  });
  const [automationOpen, setAutomationOpen] = useState(false);
  const toastSeq = useRef(0);

  const toggleAgent = useCallback(() => {
    setAgentOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(AGENT_OPEN_KEY, next ? "1" : "0");
      } catch {
        // persistence is best-effort
      }
      return next;
    });
  }, []);

  const notify = useCallback((kind: "success" | "error", text: string) => {
    const id = ++toastSeq.current;
    setToasts((prev) => [...prev.slice(-3), { id, kind, text }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4_500);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(WATCH_KEY, JSON.stringify(watchlist));
    } catch {
      // storage may be unavailable; the in-memory list still works
    }
  }, [watchlist]);

  // Pull the shared watchlist from the server. Content equality prevents new
  // array identities from resetting the quote poll every sync tick.
  const refreshWatchlist = useCallback(async () => {
    try {
      const remote = await api.watchlist();
      const symbols = remote.map((item) => item.symbol);
      if (symbols.length === 0) return;
      setWatchlist((prev) => {
        const same =
          prev.length === symbols.length && prev.every((symbol, index) => symbol === symbols[index]);
        return same ? prev : symbols;
      });
      setBackendOk(true);
    } catch {
      // Backend unavailable: keep the localStorage-cached list and retry.
    }
  }, []);

  // One-time migration of the pre-server localStorage list, then start the
  // watchlist sync poll (picks up symbols the agent adds via paper_watchlist).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await api.addWatchlistBulk(loadWatchlist(), "migration");
        const remote = await api.watchlist();
        if (!cancelled && remote.length > 0) setWatchlist(remote.map((item) => item.symbol));
      } catch {
        // Server down on first load: the local list remains usable until reconnect.
      }
    })();
    const timer = setInterval(() => void refreshWatchlist(), WATCHLIST_SYNC_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [refreshWatchlist]);

  const refreshBook = useCallback(async () => {
    try {
      const [acc, pos, ord, trd, cnd] = await Promise.all([
        api.account(),
        api.positions(),
        api.orders(),
        api.trades(),
        api.conditionalOrders(),
      ]);
      setAccount(acc);
      setPositions(pos);
      setOrders(ord);
      setTrades(trd);
      setConditionals(cnd);
      setBackendOk(true);
    } catch {
      setBackendOk(false);
    }
  }, []);

  const refreshQuotes = useCallback(async () => {
    // Quote the watchlist plus every held symbol so position PnL stays live.
    const symbols = [...new Set([...watchlist, ...positions.map((p) => p.symbol), activeSymbol])];
    if (symbols.length === 0) return;
    try {
      const res = await api.quotes(symbols);
      setQuotes((prev) => {
        const next = { ...prev };
        for (const q of res.quotes) next[q.symbol] = q;
        return next;
      });
      setBackendOk(true);
    } catch {
      // Quote failures are non-fatal; the book poll still reports backend status.
    }
  }, [watchlist, positions, activeSymbol]);

  // Initial book load + polling loops.
  useEffect(() => {
    void refreshBook();
    const bookTimer = setInterval(() => void refreshBook(), BOOK_INTERVAL_MS);
    return () => clearInterval(bookTimer);
  }, [refreshBook]);

  useEffect(() => {
    void refreshQuotes();
    const quoteTimer = setInterval(() => void refreshQuotes(), QUOTE_INTERVAL_MS);
    return () => clearInterval(quoteTimer);
  }, [refreshQuotes]);

  const activeQuote = quotes[activeSymbol];
  const activePosition = useMemo(
    () => positions.find((p) => p.symbol === activeSymbol),
    [positions, activeSymbol],
  );

  const addSymbol = useCallback(
    (raw: string) => {
      const requested = raw.trim().toUpperCase();
      if (!requested) return;
      if (watchlist.includes(requested)) {
        setActiveSymbol(requested);
        return;
      }

      // Optimistic row; the server validates the ticker against a live quote and
      // the catch rolls it back and surfaces the reason (typo / delisted / upstream).
      setWatchlist((prev) => (prev.includes(requested) ? prev : [...prev, requested]));
      setActiveSymbol(requested);

      void api
        .addWatchlist(requested, "manual")
        .then((item) => {
          setWatchlist((prev) => prev.map((symbol) => (symbol === requested ? item.symbol : symbol)));
          setActiveSymbol((prev) => (prev === requested ? item.symbol : prev));
        })
        .catch((cause: unknown) => {
          setWatchlist((prev) => prev.filter((symbol) => symbol !== requested));
          notify("error", cause instanceof Error ? cause.message : `Failed to add ${requested}`);
        });
    },
    [watchlist, notify],
  );

  const removeSymbol = useCallback(
    (symbol: string) => {
      setWatchlist((prev) => {
        const next = prev.filter((s) => s !== symbol);
        if (activeSymbol === symbol) setActiveSymbol(next[0] ?? "AAPL");
        return next;
      });
      void api.removeWatchlist(symbol).catch((cause: unknown) => {
        notify("error", cause instanceof Error ? cause.message : `Failed to remove ${symbol}`);
        // The next watchlist sync poll restores the row if the delete failed server-side.
        void refreshWatchlist();
      });
    },
    [activeSymbol, notify, refreshWatchlist],
  );

  const handleSubmitted = useCallback(async () => {
    await refreshBook();
    await refreshQuotes();
  }, [refreshBook, refreshQuotes]);

  const handleCancel = useCallback(
    async (id: string) => {
      setCancellingId(id);
      try {
        await api.cancelOrder(id);
        notify("success", "Order cancelled");
        await refreshBook();
      } catch (cause) {
        notify("error", cause instanceof Error ? cause.message : "Cancel failed");
      } finally {
        setCancellingId(null);
      }
    },
    [notify, refreshBook],
  );

  const handleCreateConditional = useCallback(
    async (payload: CreateConditionalOrderPayload) => {
      const created = await api.createConditionalOrder(payload);
      notify(
        "success",
        `${created.kind === "trailing_stop" ? "Trailing stop" : created.kind === "stop_loss" ? "Stop-loss" : "Take-profit"} armed for ${created.symbol}`,
      );
      await refreshBook();
    },
    [notify, refreshBook],
  );

  const handleCancelConditional = useCallback(
    async (id: string) => {
      setCancellingConditionalId(id);
      try {
        await api.cancelConditionalOrder(id);
        notify("success", "Conditional rule cancelled");
        await refreshBook();
      } catch (cause) {
        notify("error", cause instanceof Error ? cause.message : "Cancel failed");
      } finally {
        setCancellingConditionalId(null);
      }
    },
    [notify, refreshBook],
  );

  const handleReset = useCallback(async () => {
    if (!window.confirm("Reset the paper account? All positions, orders and fills will be deleted and cash restored to 100,000.")) return;
    try {
      const acc = await api.resetAccount();
      setAccount(acc);
      setPositions([]);
      setOrders([]);
      setTrades([]);
      setConditionals([]);
      notify("success", "Paper account reset");
    } catch (cause) {
      notify("error", cause instanceof Error ? cause.message : "Reset failed");
    }
  }, [notify]);

  const totalPnl = account ? account.unrealizedPnl + account.realizedPnl : 0;

  return (
    <div className={`app${agentOpen ? " agent-open" : ""}`}>
      <header className="topbar">
        <div className="page-heading">
          <span className="page-title">Paper Trading</span>
          <span className="brand-sub">Live/delayed Yahoo quotes · Simulated cash only</span>
        </div>

        <div className="account-strip">
          <div className="metric">
            <span className="label">Total equity (USD)</span>
            <span className="value">{account ? fmtMoney(account.equity) : "Loading…"}</span>
          </div>
          <div className="metric">
            <span className="label">Available cash</span>
            <span className="value small">{account ? fmtMoney(account.cash) : "—"}</span>
          </div>
          <div className="metric">
            <span className="label">Market value</span>
            <span className="value small">{account ? fmtMoney(account.marketValue) : "—"}</span>
          </div>
          <div className="metric">
            <span className="label">Total P&amp;L (unrealized + realized)</span>
            <span className={`value small ${pnlClass(totalPnl)}`}>
              {account ? `${fmtSignedMoney(totalPnl)} (${fmtPercent(account.unrealizedPnlPercent)})` : "—"}
            </span>
          </div>
          <div className="topbar-actions">
            <button
              type="button"
              className="btn btn-ghost automation-open-btn"
              aria-pressed={automationOpen}
              onClick={() => setAutomationOpen(true)}
              title="DCA and rebalance strategy bots"
            >
              Automation
            </button>
            <button
              type="button"
              className={`btn btn-agent-toggle${agentOpen ? " active" : ""}`}
              aria-pressed={agentOpen}
              onClick={toggleAgent}
            >
              <span className="agent-toggle-dot" />
              AI Agent
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => void handleReset()}>
              Reset account
            </button>
          </div>
        </div>
      </header>

      <RiskBar notify={notify} />

      {!backendOk && (
        <div className="boot-banner">
          Cannot reach the backend API (http://127.0.0.1:3101). Start it with{" "}
          <code>npm run paper:server</code> (or <code>npm start</code> in <code>server/</code>).
          Quotes, account and orders are temporarily unavailable; the page reconnects automatically.
        </div>
      )}

      {agentOpen ? (
        <div
          className="agent-backdrop"
          onClick={() => setAgentOpen(false)}
          aria-hidden="true"
        />
      ) : null}

      <main className="workspace">
        <section className="panel panel-watch">
          <Watchlist
            symbols={watchlist}
            active={activeSymbol}
            quotes={quotes}
            onSelect={setActiveSymbol}
            onAdd={addSymbol}
            onRemove={removeSymbol}
          />
        </section>

        <section className="panel panel-chart">
          {activeSymbol ? (
            <ChartPanel symbol={activeSymbol} quote={activeQuote} />
          ) : (
            <div className="empty-state">Add and select a symbol from the watchlist first</div>
          )}
        </section>

        <section className="panel panel-ticket">
          <div className="panel-body" style={{ paddingTop: 14 }}>
            <OrderTicket
              symbol={activeSymbol}
              quote={activeQuote}
              cash={account?.cash ?? 0}
              positionQuantity={activePosition?.quantity ?? 0}
              onSubmitted={() => void handleSubmitted()}
              notify={notify}
            />
          </div>
        </section>

        <section className="panel panel-bottom">
          <BottomPanel
            positions={positions}
            orders={orders}
            trades={trades}
            conditionals={conditionals}
            quotes={quotes}
            onCancel={(id) => void handleCancel(id)}
            cancellingId={cancellingId}
            onCreateConditional={handleCreateConditional}
            onCancelConditional={(id) => void handleCancelConditional(id)}
            cancellingConditionalId={cancellingConditionalId}
          />
        </section>

        <AgentPanel onClose={() => setAgentOpen(false)} />
      </main>

      <div className="toast-host">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>

      <AutomationPanel open={automationOpen} onClose={() => setAutomationOpen(false)} notify={notify} />
    </div>
  );
}
