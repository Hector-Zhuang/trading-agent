// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * Agent tool for the shared web watchlist.
 *
 * Registered only when PAPER_TRADING_URL is set (same gate as paper_trade).
 * Unlike order proposals, watchlist edits take effect immediately: the watchlist
 * is a research organization tool, not a trade and moves no money. The web UI
 * polls GET /api/watchlist, so symbols added here show up in the left panel.
 */
import { z } from "zod";
import { defineTool, ToolRefusalError } from "./tool.js";
import { paperRequest } from "./paper-client.js";

type WatchlistRow = {
  symbol: string;
  source: string;
  createdAt: string;
};

type SymbolSearchResponse = {
  query: string;
  count: number;
  results: Array<{
    symbol: string;
    name: string;
    exchange: string | null;
    quoteType: string | null;
    sector: string | null;
    industry: string | null;
  }>;
};

export function paperWatchlistTool() {
  return defineTool({
    name: "paper_watchlist",
    kind: "control",
    parallelSafe: false,
    description:
      "Manage the user's stock WATCHLIST in the TradingAgents web terminal (the symbol list in the left panel). " +
      "Actions: 'search' finds tradable instruments by company name, ticker or theme via Yahoo Finance and returns " +
      "symbol, name, exchange, instrument type and sector/industry; 'list' returns the symbols currently saved; " +
      "'add' adds one symbol to the watchlist immediately, after server-side quote validation, and it appears in the web UI. " +
      "Adding to the watchlist is NOT an order: no cash or position changes and no approval is needed. " +
      "When the user asks you to find or pick stocks for the watchlist: (1) use your research/market tools plus 'search' to " +
      "identify well-grounded candidates and resolve company names to tickers; (2) call 'list' and skip symbols already present; " +
      "(3) call 'add' once per chosen symbol. Prefer liquid US equities/ETFs with verifiable quotes (e.g. AAPL, BRK-B) or " +
      "crypto pairs such as BTC-USD, ETH-USD, SOL-USD (search 'bitcoin'/'ethereum' or use the bare symbol BTC/ETH/SOL, which " +
      "the server resolves to its -USD pair); do not invent tickers and do not add a symbol that search/quote cannot validate. " +
      "Do not call paper_trade unless the user separately asks for a trade proposal.",
    input: z.object({
      action: z.enum(["search", "list", "add"]).describe("What to do with the watchlist"),
      query: z
        .string()
        .min(1)
        .max(120)
        .optional()
        .describe("Keyword for action=search: company name, ticker or theme, e.g. 'semiconductor', 'Apple', 'high dividend'"),
      symbol: z.string().min(1).max(24).optional().describe("Ticker for action=add, e.g. AAPL, BRK-B, BTC-USD"),
    }),
    label: (input) => {
      if (input.action === "search") return `search ${input.query ?? ""}`.trim();
      if (input.action === "add") return `add ${input.symbol ?? ""} to watchlist`;
      return "list watchlist";
    },
    async run(input, context) {
      if (input.action === "search") {
        if (!input.query) throw new ToolRefusalError("action=search requires a query (company name, ticker or theme keyword).");
        const data = await paperRequest<SymbolSearchResponse>(
          `/api/market/search?q=${encodeURIComponent(input.query)}&limit=8`,
          undefined,
          context,
        );
        if (!data.results.length) {
          return {
            summary: `no matches for "${data.query}"`,
            text: `No tradable instruments matched "${data.query}". Try the exact company name or ticker instead of a broad theme.`,
          };
        }
        const lines = data.results.map((r) => {
          const tags = [r.exchange, r.quoteType, r.sector ? `${r.sector}${r.industry ? ` / ${r.industry}` : ""}` : null]
            .filter(Boolean)
            .join(", ");
          return `- ${r.symbol} — ${r.name}${tags ? ` (${tags})` : ""}`;
        });
        return {
          summary: `${data.count} match(es) for "${data.query}"`,
          text: [
            `Search results for "${data.query}" (pick a symbol, then call action=add; call action=list first to avoid duplicates):`,
            ...lines,
          ].join("\n"),
        };
      }

      if (input.action === "list") {
        const rows = await paperRequest<WatchlistRow[]>("/api/watchlist", undefined, context);
        if (!rows.length) {
          return { summary: "watchlist empty", text: "The web watchlist is currently empty." };
        }
        return {
          summary: `${rows.length} symbol(s): ${rows.map((r) => r.symbol).join(", ")}`,
          text: ["Current web watchlist:", ...rows.map((r) => `- ${r.symbol} (source: ${r.source})`)].join("\n"),
        };
      }

      // action === "add"
      if (!input.symbol) throw new ToolRefusalError("action=add requires a symbol (validated server-side against Yahoo quotes).");
      const row = await paperRequest<WatchlistRow>(
        "/api/watchlist",
        { method: "POST", body: JSON.stringify({ symbol: input.symbol, source: "agent" }) },
        context,
      );
      return {
        summary: `added ${row.symbol} to watchlist`,
        text: [
          `Added ${row.symbol} to the user's web watchlist (source: ${row.source}).`,
          "The symbol now appears in the left Watchlist panel and its quotes/chart become available.",
          "This is a watchlist entry only: no order was placed and no cash or position changed.",
        ].join("\n"),
      };
    },
  });
}
