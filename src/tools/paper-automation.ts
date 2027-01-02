// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * Agent bridge for creating paused DCA and portfolio-rebalance strategies in
 * the local paper terminal. A person must enable a strategy in the UI before
 * it can schedule any simulated orders.
 */
import { z } from "zod";
import { defineTool, ToolRefusalError } from "./tool.js";
import { paperRequest } from "./paper-client.js";

type Strategy = {
  id: string;
  kind: "dca" | "rebalance";
  name: string;
  enabled: boolean;
  runEverySeconds: number;
  params: { symbol?: string; amountUsd?: number; targets?: Array<{ symbol: string; targetWeightPct: number }>; thresholdPct?: number };
};

const targetSchema = z
  .object({
    symbol: z.string().min(1).max(24).describe("Ticker or pair, such as AAPL or BTC-USD"),
    targetWeightPct: z.number().positive().max(100).describe("Desired percentage of total account equity"),
  })
  .strict();

function scheduleLabel(seconds: number): string {
  const known: Record<number, string> = {
    60: "every 1 minute",
    300: "every 5 minutes",
    3600: "hourly",
    86400: "daily",
    604800: "weekly",
  };
  return known[seconds] ?? `every ${seconds} seconds`;
}

export function paperAutomationTool() {
  return defineTool({
    name: "paper_automation",
    kind: "control",
    parallelSafe: false,
    description:
      "Manage scheduled strategies in the user's local PAPER (simulated, zero real money) TradingAgents terminal. " +
      "Actions: 'list' reads configured strategies; 'create_dca' saves a recurring fixed-dollar buy for one symbol; " +
      "'create_rebalance' saves target percentage weights across symbols and a drift threshold. For either create action, " +
      "runEverySeconds is required (60=1 minute, 300=5 minutes, 3600=hourly, 86400=daily, 604800=weekly). " +
      "Always explain the amount, symbols, target percentages and schedule before creating; do not guess missing values. " +
      "Every strategy created by this tool is saved DISABLED and cannot place scheduled orders until the user enables it " +
      "in the Automation panel. Never claim it is running, and do not try to enable it. This is not a real broker.",
    input: z
      .object({
        action: z.enum(["list", "create_dca", "create_rebalance"]).describe("Read strategies or create a paused strategy draft"),
        name: z.string().max(80).optional().describe("Optional readable strategy name"),
        symbol: z.string().min(1).max(24).optional().describe("DCA symbol, e.g. AAPL or BTC-USD"),
        amountUsd: z.number().positive().max(1_000_000).optional().describe("Dollar amount to buy on each DCA run"),
        runEverySeconds: z.number().int().min(5).max(2_592_000).optional().describe("Required schedule interval in seconds"),
        targets: z.array(targetSchema).min(1).max(20).optional().describe("Rebalance symbols and target portfolio percentages; weights must total 100"),
        thresholdPct: z.number().min(0.1).max(50).optional().describe("Rebalance only when a target is off by more than this percentage of account equity; defaults to 1"),
      })
      .strict(),
    label: (input) => {
      if (input.action === "create_dca") return `draft DCA ${input.symbol ?? ""}`.trim();
      if (input.action === "create_rebalance") return "draft portfolio rebalance";
      return "list paper strategies";
    },
    async run(input, context) {
      if (input.action === "list") {
        const strategies = await paperRequest<Strategy[]>("/api/agent/automation/strategies", undefined, context);
        if (!strategies.length) return { summary: "no strategies", text: "No DCA or rebalance strategies have been created." };
        const rows = strategies.map((s) => {
          const status = s.enabled ? "enabled" : "paused";
          const schedule = scheduleLabel(s.runEverySeconds);
          const details =
            s.kind === "dca"
              ? `${s.params.symbol} · $${s.params.amountUsd} per run`
              : `${(s.params.targets ?? []).map((t) => `${t.symbol} ${t.targetWeightPct}%`).join(", ")} · ${s.params.thresholdPct ?? 1}% drift band`;
          return `- ${s.name} [${status}] · ${details} · ${schedule} · id ${s.id}`;
        });
        return { summary: `${strategies.length} paper strategy/strategies`, text: ["Paper automation strategies:", ...rows].join("\n") };
      }

      if (input.runEverySeconds === undefined) {
        throw new ToolRefusalError("Creating a strategy requires runEverySeconds. Ask the user for a schedule instead of guessing.");
      }

      let kind: Strategy["kind"];
      let params: Strategy["params"];
      if (input.action === "create_dca") {
        if (!input.symbol || input.amountUsd === undefined) {
          throw new ToolRefusalError("create_dca requires a symbol and amountUsd per run.");
        }
        kind = "dca";
        params = { symbol: input.symbol, amountUsd: input.amountUsd };
      } else {
        if (!input.targets?.length) {
          throw new ToolRefusalError("create_rebalance requires target symbols and percentages.");
        }
        const total = input.targets.reduce((sum, target) => sum + target.targetWeightPct, 0);
        if (Math.abs(total - 100) > 0.5) {
          throw new ToolRefusalError(`Rebalance target percentages must total 100%; these add up to ${total}%.`);
        }
        kind = "rebalance";
        params = { targets: input.targets, ...(input.thresholdPct !== undefined ? { thresholdPct: input.thresholdPct } : {}) };
      }

      const strategy = await paperRequest<Strategy>(
        "/api/agent/automation/strategies",
        {
          method: "POST",
          body: JSON.stringify({
            kind,
            name: input.name,
            enabled: false,
            runEverySeconds: input.runEverySeconds,
            params,
          }),
        },
        context,
      );
      const details =
        strategy.kind === "dca"
          ? `${strategy.params.symbol} · $${strategy.params.amountUsd} per run`
          : `${(strategy.params.targets ?? []).map((t) => `${t.symbol} ${t.targetWeightPct}%`).join(", ")} · ${strategy.params.thresholdPct ?? 1}% drift band`;
      return {
        summary: `created paused ${strategy.kind === "dca" ? "DCA" : "rebalance"} draft: ${strategy.name}`,
        text: [
          `Created the paused paper strategy “${strategy.name}” (${strategy.id}).`,
          `Configuration: ${details}; ${scheduleLabel(strategy.runEverySeconds)}.`,
          "It is disabled and will not place scheduled orders. The user can review and enable it in the Automation panel.",
        ].join("\n"),
      };
    },
  });
}
