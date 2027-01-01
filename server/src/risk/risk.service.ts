import { ForbiddenException, Injectable } from "@nestjs/common";
import { DatabaseService } from "../db/database.service";
import { UpdateRiskSettingsDto } from "./dto/update-risk-settings.dto";
import type { OrderOrigin, RiskSettingsRow, RiskStatusDto, RiskState } from "./risk.models";

function nowIso(): string {
  return new Date().toISOString();
}

function todayKey(): string {
  return nowIso().slice(0, 10);
}

/**
 * Centralized pre-trade policy and daily-loss circuit state. Every order path
 * (manual UI, conditional rules, strategy bots) passes through
 * assertOrderAllowed inside TradingService, so the gates cannot be bypassed by
 * a new caller. State lives in the singleton risk_settings row.
 */
@Injectable()
export class RiskService {
  constructor(private readonly db: DatabaseService) {}

  getRow(): RiskSettingsRow {
    const row = this.db.db.prepare("SELECT * FROM risk_settings WHERE id = 1").get() as
      | RiskSettingsRow
      | undefined;
    if (!row) throw new Error("risk_settings singleton row missing");
    return row;
  }

  getStatus(): RiskStatusDto {
    const r = this.getRow();
    const dailyPnl =
      r.day_start_equity !== null && r.last_equity !== null ? r.last_equity - r.day_start_equity : null;
    const dailyPnlPct =
      r.day_start_equity !== null && r.day_start_equity > 0 && dailyPnl !== null
        ? (dailyPnl / r.day_start_equity) * 100
        : null;

    let state: RiskState = "ok";
    if (r.kill_switch === 1) state = "killed";
    else if (r.circuit_tripped === 1) state = "circuit";
    else if (r.automation_enabled === 0) state = "automation_paused";

    return {
      killSwitch: r.kill_switch === 1,
      automationEnabled: r.automation_enabled === 1,
      maxOrderNotional: r.max_order_notional,
      maxDailyLossPct: r.max_daily_loss_pct,
      circuitTripped: r.circuit_tripped === 1,
      tripReason: r.trip_reason,
      trippedAt: r.tripped_at,
      dayKey: r.day_key,
      dayStartEquity: r.day_start_equity,
      lastEquity: r.last_equity,
      lastEquityAt: r.last_equity_at,
      dailyPnl: dailyPnl === null ? null : Math.round(dailyPnl * 100) / 100,
      dailyPnlPct: dailyPnlPct === null ? null : Math.round(dailyPnlPct * 10000) / 10000,
      state,
    };
  }

  update(dto: UpdateRiskSettingsDto): RiskStatusDto {
    const current = this.getRow();
    const next = {
      kill_switch: dto.killSwitch === undefined ? current.kill_switch : dto.killSwitch ? 1 : 0,
      automation_enabled:
        dto.automationEnabled === undefined ? current.automation_enabled : dto.automationEnabled ? 1 : 0,
      max_order_notional: dto.maxOrderNotional ?? current.max_order_notional,
      max_daily_loss_pct: dto.maxDailyLossPct ?? current.max_daily_loss_pct,
    };
    this.db.db
      .prepare(
        `UPDATE risk_settings
           SET kill_switch = ?, automation_enabled = ?, max_order_notional = ?,
               max_daily_loss_pct = ?, updated_at = ?
         WHERE id = 1`,
      )
      .run(
        next.kill_switch,
        next.automation_enabled,
        next.max_order_notional,
        next.max_daily_loss_pct,
        nowIso(),
      );
    return this.getStatus();
  }

  /** Clear a tripped daily-loss breaker after the operator has reviewed it. */
  resetCircuit(): RiskStatusDto {
    this.db.db
      .prepare(
        `UPDATE risk_settings
           SET circuit_tripped = 0, trip_reason = NULL, tripped_at = NULL, updated_at = ?
         WHERE id = 1`,
      )
      .run(nowIso());
    return this.getStatus();
  }

  /**
   * Hard pre-trade gates. Throws ForbiddenException (mapped to HTTP 403) when
   * the order must not reach the matching/execution path.
   */
  assertOrderAllowed(input: { origin: OrderOrigin; notional: number }): void {
    const r = this.getRow();
    if (r.kill_switch === 1) {
      throw new ForbiddenException("Kill switch is active — all trading is halted. Turn it off in the Risk bar to resume.");
    }
    if (r.circuit_tripped === 1) {
      throw new ForbiddenException(
        `Daily-loss circuit breaker is tripped (${r.trip_reason ?? "risk limit reached"}). Review and reset it in the Risk bar before trading.`,
      );
    }
    if (input.origin !== "manual" && r.automation_enabled === 0) {
      throw new ForbiddenException("Automated trading is paused — enable the Automation switch in the Risk bar.");
    }
    if (Number.isFinite(input.notional) && input.notional > r.max_order_notional + 1e-6) {
      throw new ForbiddenException(
        `Order notional ${input.notional.toFixed(2)} exceeds the per-order risk limit of ${r.max_order_notional.toFixed(2)} USD.`,
      );
    }
  }

  /**
   * Feed the latest total equity snapshot (called periodically by the monitor).
   * Rolls the daily baseline at a new UTC day and trips the breaker when the
   * equity drawdown from the day's baseline breaches the configured percentage.
   */
  noteEquity(equity: number): RiskStatusDto {
    if (!Number.isFinite(equity) || equity <= 0) return this.getStatus();
    const r = this.getRow();
    const ts = nowIso();
    const day = todayKey();

    if (r.day_key !== day || r.day_start_equity === null) {
      // New trading day: establish a fresh baseline and clear yesterday's trip.
      this.db.db
        .prepare(
          `UPDATE risk_settings
             SET day_key = ?, day_start_equity = ?, last_equity = ?, last_equity_at = ?,
                 circuit_tripped = 0, trip_reason = NULL, tripped_at = NULL, updated_at = ?
           WHERE id = 1`,
        )
        .run(day, equity, equity, ts, ts);
      return this.getStatus();
    }

    if (r.circuit_tripped === 0 && r.max_daily_loss_pct > 0 && r.day_start_equity > 0) {
      const threshold = r.day_start_equity * (r.max_daily_loss_pct / 100);
      const loss = r.day_start_equity - equity;
      if (loss >= threshold - 1e-6) {
        const pct = ((loss / r.day_start_equity) * 100).toFixed(2);
        const reason = `daily loss ${loss.toFixed(2)} USD (-${pct}%) reached limit ${r.max_daily_loss_pct}%`;
        this.db.db
          .prepare(
            `UPDATE risk_settings
               SET last_equity = ?, last_equity_at = ?, circuit_tripped = 1,
                   trip_reason = ?, tripped_at = ?, updated_at = ?
             WHERE id = 1`,
          )
          .run(equity, ts, reason, ts, ts);
        return this.getStatus();
      }
    }

    this.db.db
      .prepare("UPDATE risk_settings SET last_equity = ?, last_equity_at = ?, updated_at = ? WHERE id = 1")
      .run(equity, ts, ts);
    return this.getStatus();
  }
}
