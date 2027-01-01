// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * Bridge from the agent to the local TradingAgents **paper-trading** web terminal.
 *
 * It is only registered when PAPER_TRADING_URL is set (the NestJS web server sets it for the
 * headless CLI child it spawns). The tool never fills an order itself: `propose_order` creates a
 * pending proposal that a human must approve in the web UI, after which the server runs the normal
 * risk-checked paper order path. This keeps the human-in-the-loop guard explicit.
 */
import { z } from "zod";
import { defineTool, ToolRefusalError } from "./tool.js";
import { paperMoney, paperRequest } from "./paper-client.js";

type ProposalCreated = { id: string; status: string };

export function paperTradeTool() {
  return defineTool({
    name: "paper_trade",
    kind: "control",
    parallelSafe: false,
    description:
      "Interact with the user's local PAPER (simulated, zero real money) trading account in the TradingAgents web terminal. " +
      "Actions: 'account' reads cash, equity, market value, unrealized and realized PnL; 'positions' lists current holdings; " +
      "'propose_order' creates a PROPOSED paper order that stays PENDING and is NOT executed until the user explicitly clicks " +
      "Approve in the web UI. When the user asks to buy/sell in the paper account, or your research concludes a trade should be " +
      "placed, FIRST read account/positions as needed, THEN call propose_order with symbol, side ('buy'|'sell'), type " +
      "('market'|'limit'), positive quantity, optional limitPrice for limit orders, and a short rationale. " +
      "Never claim an order was filled after propose_order: report that it is awaiting the user's approval in the web UI and " +
      "that cash/positions only change after approval. This is not a real broker and cannot place real trades.",
    input: z.object({
      action: z.enum(["account", "positions", "propose_order"]).describe("What to do"),
      symbol: z.string().min(1).max(24).optional().describe("Ticker, e.g. AAPL, BRK-B, or crypto BTC-USD (bare BTC/ETH/SOL are accepted and resolved to -USD)"),
      side: z.enum(["buy", "sell"]).optional(),
      type: z.enum(["market", "limit"]).optional(),
      quantity: z.number().positive().max(1e12).optional().describe("Shares for equities; fractional units allowed for crypto (e.g. 0.0025 BTC)"),
      limitPrice: z.number().positive().max(1e9).optional(),
      rationale: z.string().max(600).optional().describe("One or two sentences grounded in your analysis"),
    }),
    label: (input) =>
      input.action === "propose_order"
        ? `propose ${input.side ?? ""} ${input.quantity ?? ""} ${input.symbol ?? ""}`.trim()
        : `paper ${input.action}`,
    async run(input, context) {
      if (input.action === "account") {
        const account = await paperRequest<Record<string, unknown>>("/api/account", undefined, context);
        return {
          summary: `equity ${paperMoney(account.equity)} · cash ${paperMoney(account.cash)}`,
          text: [
            "Paper account snapshot (USD):",
            `- name: ${String(account.name ?? "paper")}`,
            `- cash: ${paperMoney(account.cash)}`,
            `- market value: ${paperMoney(account.marketValue)}`,
            `- equity: ${paperMoney(account.equity)}`,
            `- unrealized PnL: ${paperMoney(account.unrealizedPnl)} (${paperMoney(account.unrealizedPnlPercent)}%)`,
            `- realized PnL: ${paperMoney(account.realizedPnl)}`,
            "Use these exact figures for position sizing; do not invent balances.",
          ].join("\n"),
        };
      }

      if (input.action === "positions") {
        const positions = await paperRequest<Array<Record<string, unknown>>>("/api/positions", undefined, context);
        if (!positions.length) {
          return { summary: "no positions", text: "The paper account currently holds no positions." };
        }
        const lines = positions.map((p) =>
          [
            `- ${String(p.symbol)}: qty ${String(p.quantity)}, avgCost ${paperMoney(p.avgCost)}, last ${paperMoney(p.lastPrice)},`,
            `marketValue ${paperMoney(p.marketValue)}, unrealizedPnL ${paperMoney(p.unrealizedPnl)} (${paperMoney(p.unrealizedPnlPercent)}%), weight ${paperMoney(p.weight)}%`,
          ].join(" "),
        );
        return { summary: `${positions.length} position(s)`, text: ["Current paper positions:", ...lines].join("\n") };
      }

      // propose_order
      if (!input.symbol || !input.side || !input.type || !input.quantity) {
        throw new ToolRefusalError(
          "propose_order requires symbol, side, type and a positive quantity (and limitPrice for limit orders).",
        );
      }
      if (input.type === "limit" && typeof input.limitPrice !== "number") {
        throw new ToolRefusalError("A limit proposal requires a positive limitPrice.");
      }

      const proposal = await paperRequest<ProposalCreated>(
        "/api/agent/proposals",
        {
          method: "POST",
          body: JSON.stringify({
            symbol: input.symbol,
            side: input.side,
            type: input.type,
            quantity: input.quantity,
            ...(input.limitPrice !== undefined ? { limitPrice: input.limitPrice } : {}),
            ...(input.rationale ? { rationale: input.rationale } : {}),
            ...(context.call ? { toolCallId: context.call } : {}),
          }),
        },
        context,
      );

      const headline = `${input.side === "buy" ? "BUY" : "SELL"} ${input.quantity} ${input.symbol.toUpperCase()} ${
        input.type === "market" ? "at market" : `limit ${input.limitPrice}`
      }`;

      return {
        summary: `pending proposal ${proposal.id}: ${headline} (awaiting web approval, not filled)`,
        text: [
          `Created PENDING paper-trade proposal ${proposal.id} (status: ${proposal.status}).`,
          `Order intent: ${headline}.`,
          input.rationale ? `Rationale: ${input.rationale}` : "",
          "IMPORTANT: The order has NOT been submitted or filled. No cash or position changed. It is shown to the user in the web chat timeline with Approve / Dismiss buttons.",
          "Tell the user the proposal is waiting for their explicit approval in the web UI. Only after they approve and the server fills it can you report an execution price or updated holdings.",
        ]
          .filter(Boolean)
          .join("\n"),
      };
    },
  });
}
