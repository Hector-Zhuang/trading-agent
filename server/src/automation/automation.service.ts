import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { DatabaseService } from "../db/database.service";
import { MarketService } from "../market/market.service";
import { RiskService } from "../risk/risk.service";
import { TradingService } from "../trading/trading.service";
import { CreateOrderDto } from "../trading/dto/create-order.dto";
import { CreateAutomationStrategyDto, UpdateAutomationStrategyDto } from "./dto/automation-strategy.dto";
import type {
  AutomationRunDto,
  AutomationStrategyDto,
  DcaParams,
  RebalanceParams,
  RunRow,
  StrategyAction,
  StrategyKind,
  StrategyParams,
  StrategyRow,
} from "./automation.models";

const QTY_EPS = 1e-8;

function nowIso(): string {
  return new Date().toISOString();
}

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${randomUUID().replaceAll("-", "").slice(0, 8)}`;
}

function floor8(value: number): number {
  return Math.floor(value * 1e8) / 1e8;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * L2 strategy bots. Strategies are rows in automation_strategies; every
 * execution (scheduled or manual) writes one automation_runs audit row. Orders
 * always go through TradingService.createOrder with origin "strategy", so the
 * centralized risk gates (kill switch / circuit / automation switch / notional
 * limit) apply exactly as they do for conditional rules.
 */
@Injectable()
export class AutomationService {
  private readonly running = new Set<string>();

  constructor(
    private readonly db: DatabaseService,
    private readonly market: MarketService,
    private readonly trading: TradingService,
    private readonly risk: RiskService,
  ) {}

  // ------------------------------------------------------------- strategies

  create(dto: CreateAutomationStrategyDto): AutomationStrategyDto {
    const kind = dto.kind as StrategyKind;
    const params = this.validateParams(kind, dto.params);
    const enabled = dto.enabled ?? true;
    const ts = nowIso();
    const id = newId("ast");
    const name = (dto.name?.trim() || this.defaultName(kind, params)).slice(0, 80);
    const nextRunAt = new Date(Date.now() + dto.runEverySeconds * 1000).toISOString();

    this.db.db
      .prepare(
        `INSERT INTO automation_strategies
          (id, kind, name, enabled, run_every_seconds, params_json, next_run_at, last_run_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(id, kind, name, enabled ? 1 : 0, dto.runEverySeconds, JSON.stringify(params), nextRunAt, ts, ts);

    return this.get(id);
  }

  list(): AutomationStrategyDto[] {
    const rows = this.db.db
      .prepare("SELECT * FROM automation_strategies ORDER BY created_at DESC")
      .all() as StrategyRow[];
    return rows.map((r) => this.toDto(r));
  }

  get(id: string): AutomationStrategyDto {
    return this.toDto(this.getRow(id));
  }

  update(id: string, dto: UpdateAutomationStrategyDto): AutomationStrategyDto {
    const row = this.getRow(id);
    const kind = row.kind;
    const params = dto.params ? this.validateParams(kind, dto.params) : JSON.parse(row.params_json);
    const enabled = dto.enabled === undefined ? row.enabled === 1 : dto.enabled;
    const runEverySeconds = dto.runEverySeconds ?? row.run_every_seconds;
    const name = dto.name?.trim() ? dto.name.trim().slice(0, 80) : row.name;
    const ts = nowIso();

    // Re-enabling a due/disabled strategy schedules its next run in the future.
    let nextRunAt = row.next_run_at;
    if (enabled && row.enabled === 0 && new Date(row.next_run_at).getTime() <= Date.now()) {
      nextRunAt = new Date(Date.now() + runEverySeconds * 1000).toISOString();
    }

    this.db.db
      .prepare(
        `UPDATE automation_strategies
           SET name = ?, enabled = ?, run_every_seconds = ?, params_json = ?,
               next_run_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(name, enabled ? 1 : 0, runEverySeconds, JSON.stringify(params), nextRunAt, ts, id);
    return this.get(id);
  }

  remove(id: string): { ok: true; id: string } {
    this.getRow(id);
    this.db.db.prepare("DELETE FROM automation_runs WHERE strategy_id = ?").run(id);
    this.db.db.prepare("DELETE FROM automation_strategies WHERE id = ?").run(id);
    return { ok: true, id };
  }

  private getRow(id: string): StrategyRow {
    const row = this.db.db.prepare("SELECT * FROM automation_strategies WHERE id = ?").get(id) as
      | StrategyRow
      | undefined;
    if (!row) throw new NotFoundException(`Strategy not found: ${id}`);
    return row;
  }

  private toDto(row: StrategyRow): AutomationStrategyDto {
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      enabled: row.enabled === 1,
      runEverySeconds: row.run_every_seconds,
      params: JSON.parse(row.params_json) as StrategyParams,
      nextRunAt: row.next_run_at,
      lastRunAt: row.last_run_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private defaultName(kind: StrategyKind, params: StrategyParams): string {
    if (kind === "dca") {
      const p = params as DcaParams;
      return `${p.symbol} · $${p.amountUsd} / run`;
    }
    const rb = params as RebalanceParams;
    return `Rebalance ${rb.targets.map((t) => t.symbol).join("/")}`;
  }

  private validateParams(kind: StrategyKind, raw: Record<string, unknown>): StrategyParams {
    if (kind === "dca") {
      const symbol = typeof raw.symbol === "string" ? this.market.normalizeSymbol(raw.symbol) : "";
      const amountUsd = Number(raw.amountUsd);
      if (!symbol) throw new BadRequestException("DCA requires a symbol");
      if (!Number.isFinite(amountUsd) || amountUsd <= 0 || amountUsd > 1_000_000) {
        throw new BadRequestException("DCA amountUsd must be a number between 0 and 1,000,000");
      }
      return { symbol, amountUsd: round2(amountUsd) };
    }

    const rawTargets = Array.isArray(raw.targets) ? raw.targets : [];
    if (rawTargets.length < 1 || rawTargets.length > 20) {
      throw new BadRequestException("Rebalance requires 1..20 targets");
    }
    const targets = rawTargets.map((t, i) => {
      const obj = (t ?? {}) as Record<string, unknown>;
      const symbol = typeof obj.symbol === "string" ? this.market.normalizeSymbol(obj.symbol) : "";
      const weight = Number(obj.targetWeightPct);
      if (!symbol) throw new BadRequestException(`Target #${i + 1} is missing a symbol`);
      if (!Number.isFinite(weight) || weight <= 0 || weight > 100) {
        throw new BadRequestException(`Target ${symbol} weight must be between 0 and 100`);
      }
      return { symbol, targetWeightPct: round2(weight) };
    });
    const sum = targets.reduce((acc, t) => acc + t.targetWeightPct, 0);
    if (Math.abs(sum - 100) > 0.5) {
      throw new BadRequestException(`Target weights must sum to 100% (currently ${round2(sum)}%)`);
    }
    const thresholdPct =
      raw.thresholdPct === undefined ? 1 : Math.min(50, Math.max(0.1, Number(raw.thresholdPct) || 1));
    return { targets, thresholdPct: round2(thresholdPct) };
  }

  // ------------------------------------------------------------------- runs

  listRuns(strategyId?: string, limit = 100): AutomationRunDto[] {
    const rows = strategyId
      ? (this.db.db
          .prepare(
            `SELECT r.*, s.name AS strategy_name FROM automation_runs r
             LEFT JOIN automation_strategies s ON s.id = r.strategy_id
             WHERE r.strategy_id = ? ORDER BY r.started_at DESC LIMIT ?`,
          )
          .all(strategyId, limit) as (RunRow & { strategy_name: string | null })[])
      : (this.db.db
          .prepare(
            `SELECT r.*, s.name AS strategy_name FROM automation_runs r
             LEFT JOIN automation_strategies s ON s.id = r.strategy_id
             ORDER BY r.started_at DESC LIMIT ?`,
          )
          .all(limit) as (RunRow & { strategy_name: string | null })[]);
    return rows.map((r) => this.toRunDto(r));
  }

  private toRunDto(row: RunRow & { strategy_name?: string | null }): AutomationRunDto {
    let actions: StrategyAction[] = [];
    try {
      actions = row.actions_json ? (JSON.parse(row.actions_json) as StrategyAction[]) : [];
    } catch {
      actions = [];
    }
    return {
      id: row.id,
      strategyId: row.strategy_id,
      strategyName: row.strategy_name ?? undefined,
      trigger: row.trigger,
      status: row.status,
      actions,
      summary: row.summary,
      error: row.error,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    };
  }

  /** Manual or scheduled entry point; persists exactly one run audit row. */
  async runStrategy(id: string, trigger: "manual" | "schedule"): Promise<AutomationRunDto> {
    const row = this.getRow(id);
    if (this.running.has(id)) {
      throw new ConflictException(`Strategy ${row.name} is already executing`);
    }
    this.running.add(id);
    const startedAt = nowIso();
    const runId = newId("run");
    let status: "success" | "failed" | "skipped" = "success";
    let actions: StrategyAction[] = [];
    let summary: string | null = null;
    let error: string | null = null;

    try {
      const result = await this.execute(row);
      actions = result.actions;
      summary = result.summary;
      status = result.status;
      error = result.error ?? null;
    } catch (cause) {
      status = "failed";
      error = errorMessage(cause);
    } finally {
      this.running.delete(id);
      const finishedAt = nowIso();
      this.db.db
        .prepare(
          `INSERT INTO automation_runs
            (id, strategy_id, trigger, status, actions_json, summary, error, started_at, finished_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(runId, id, trigger, status, JSON.stringify(actions), summary, error, startedAt, finishedAt);
      this.db.db
        .prepare("UPDATE automation_strategies SET last_run_at = ?, updated_at = ? WHERE id = ?")
        .run(finishedAt, finishedAt, id);
    }

    const runs = this.listRuns(id, 1);
    return runs[0] as AutomationRunDto;
  }

  private async execute(row: StrategyRow): Promise<{
    status: "success" | "failed" | "skipped";
    actions: StrategyAction[];
    summary: string;
    error?: string;
  }> {
    // Environmental pre-flight: kill switch / circuit / automation switch.
    // Per-order notional limits are enforced inside TradingService.
    this.risk.assertOrderAllowed({ origin: "strategy", notional: 1 });

    const params = JSON.parse(row.params_json) as StrategyParams;
    if (row.kind === "dca") return this.executeDca(params as DcaParams);
    return this.executeRebalance(params as RebalanceParams);
  }

  private async executeDca(params: DcaParams): Promise<{
    status: "success";
    actions: StrategyAction[];
    summary: string;
  }> {
    const quote = await this.market.getQuote(params.symbol);
    const quantity = floor8(params.amountUsd / quote.price);
    if (!(quantity > 0)) {
      return {
        status: "success",
        actions: [{ kind: "skip", symbol: params.symbol, reason: "amount too small for 8dp quantity" }],
        summary: `Skipped DCA ${params.symbol}: $${params.amountUsd} too small`,
      };
    }
    const dto = Object.assign(new CreateOrderDto(), {
      symbol: params.symbol,
      side: "buy" as const,
      type: "market" as const,
      quantity,
    });
    const order = await this.trading.createOrder(dto, { origin: "strategy" });
    const fillPrice = order.avgFillPrice ?? quote.price;
    const notional = round2(fillPrice * quantity);
    const action: StrategyAction = {
      kind: "order",
      side: "buy",
      symbol: params.symbol,
      quantity,
      price: fillPrice,
      notionalUsd: notional,
      orderId: order.id,
    };
    return {
      status: "success",
      actions: [action],
      summary: `DCA bought ${quantity} ${params.symbol} @ ${fillPrice} (~$${notional})`,
    };
  }

  private async executeRebalance(params: RebalanceParams): Promise<{
    status: "success";
    actions: StrategyAction[];
    summary: string;
  }> {
    const targetSymbols = params.targets.map((t) => t.symbol);
    const positions = this.trading.listPositionRows().filter((p) => p.quantity > QTY_EPS);
    const positionSymbols = positions.map((p) => p.symbol);
    const quotesResp = await this.market.getQuotes([...new Set([...targetSymbols, ...positionSymbols])]);
    const priceMap = new Map(quotesResp.quotes.map((q) => [q.symbol, q.price]));

    const account = this.trading.getAccountRow();
    let equity = account.cash;
    for (const p of positions) {
      equity += p.quantity * (priceMap.get(p.symbol) ?? p.avg_cost);
    }

    const actions: StrategyAction[] = [];
    let cash = account.cash;
    let orderCount = 0;

    for (const target of params.targets) {
      const price = priceMap.get(target.symbol);
      if (typeof price !== "number" || !(price > 0)) {
        actions.push({ kind: "skip", symbol: target.symbol, reason: "quote unavailable" });
        continue;
      }
      const position = positions.find((p) => p.symbol === target.symbol);
      const currentQty = position?.quantity ?? 0;
      const currentValue = currentQty * price;
      const targetValue = (equity * target.targetWeightPct) / 100;
      const diffValue = targetValue - currentValue;
      const band = Math.max(1, (equity * params.thresholdPct) / 100);

      if (Math.abs(diffValue) <= band) {
        actions.push({
          kind: "skip",
          symbol: target.symbol,
          reason: `within ${params.thresholdPct}% band (drift ${round2(diffValue)} USD)`,
        });
        continue;
      }

      try {
        if (diffValue > 0) {
          let quantity = floor8(diffValue / price);
          if (quantity * price > cash) quantity = floor8((cash * 0.999) / price);
          if (!(quantity > 0)) {
            actions.push({ kind: "skip", symbol: target.symbol, reason: "insufficient cash" });
            continue;
          }
          const dto = Object.assign(new CreateOrderDto(), {
            symbol: target.symbol,
            side: "buy" as const,
            type: "market" as const,
            quantity,
          });
          const order = await this.trading.createOrder(dto, { origin: "strategy" });
          const fillPrice = order.avgFillPrice ?? price;
          cash -= fillPrice * quantity;
          orderCount += 1;
          actions.push({
            kind: "order",
            side: "buy",
            symbol: target.symbol,
            quantity,
            price: fillPrice,
            notionalUsd: round2(fillPrice * quantity),
            orderId: order.id,
          });
        } else {
          const sellQty = Math.min(currentQty, floor8(-diffValue / price));
          if (!(sellQty > 0)) {
            actions.push({ kind: "skip", symbol: target.symbol, reason: "no sellable position" });
            continue;
          }
          const dto = Object.assign(new CreateOrderDto(), {
            symbol: target.symbol,
            side: "sell" as const,
            type: "market" as const,
            quantity: sellQty,
          });
          const order = await this.trading.createOrder(dto, { origin: "strategy" });
          const fillPrice = order.avgFillPrice ?? price;
          cash += fillPrice * sellQty;
          orderCount += 1;
          actions.push({
            kind: "order",
            side: "sell",
            symbol: target.symbol,
            quantity: sellQty,
            price: fillPrice,
            notionalUsd: round2(fillPrice * sellQty),
            orderId: order.id,
          });
        }
      } catch (cause) {
        actions.push({ kind: "skip", symbol: target.symbol, error: errorMessage(cause) });
      }
    }

    return {
      status: "success",
      actions,
      summary: `Rebalance executed ${orderCount} order(s) across ${params.targets.length} target(s); equity ${round2(equity)}`,
    };
  }

  // ---------------------------------------------------------------- schedule

  /** Called by the scheduler tick; claims due rows atomically before running. */
  async tickDue(): Promise<number> {
    const now = nowIso();
    const due = this.db.db
      .prepare("SELECT * FROM automation_strategies WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at ASC")
      .all(now) as StrategyRow[];

    let started = 0;
    for (const row of due) {
      const nextRunAt = new Date(Date.now() + row.run_every_seconds * 1000).toISOString();
      const claim = this.db.db
        .prepare(
          "UPDATE automation_strategies SET next_run_at = ?, updated_at = ? WHERE id = ? AND next_run_at = ? AND enabled = 1",
        )
        .run(nextRunAt, nowIso(), row.id, row.next_run_at);
      if (claim.changes === 0) continue;
      started += 1;
      try {
        await this.runStrategy(row.id, "schedule");
      } catch (cause) {
        // runStrategy already persists failures; this guards unexpected throws.
        // eslint-disable-next-line no-console
        console.warn(`[automation] strategy ${row.id} tick failed:`, errorMessage(cause));
      }
    }
    return started;
  }
}
