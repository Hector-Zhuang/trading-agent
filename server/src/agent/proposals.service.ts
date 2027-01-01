import { BadRequestException, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { DatabaseService } from "../db/database.service";
import { CreateOrderDto } from "../trading/dto/create-order.dto";
import { TradingService } from "../trading/trading.service";
import { CreateProposalDto } from "./dto";
import type { ProposalDto, ProposalRow } from "./agent.types";

function nowIso(): string {
  return new Date().toISOString();
}

function toDto(row: ProposalRow): ProposalDto {
  return {
    id: row.id,
    sessionId: row.session_id,
    toolCallId: row.tool_call_id,
    symbol: row.symbol,
    side: row.side,
    type: row.type,
    quantity: row.quantity,
    limitPrice: row.limit_price,
    rationale: row.rationale,
    status: row.status,
    orderId: row.order_id,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  };
}

/**
 * Human-in-the-loop paper-trade proposals. The CLI agent creates a pending proposal;
 * only an explicit web approval turns it into a real paper order through TradingService.
 */
@Injectable()
export class ProposalsService {
  /** Shared secret the spawned CLI child uses to create proposals (loopback only). */
  readonly agentToken = randomUUID();

  constructor(
    private readonly db: DatabaseService,
    private readonly trading: TradingService,
  ) {}

  /** Validate the `x-agent-token` header on agent -> server calls. */
  verifyToken(token: string | undefined): void {
    if (!token || token !== this.agentToken) throw new UnauthorizedException("invalid agent token");
  }

  create(input: CreateProposalDto): ProposalDto {
    if (input.type === "limit" && !(typeof input.limitPrice === "number" && input.limitPrice > 0)) {
      throw new BadRequestException("Limit proposals require a limitPrice greater than 0");
    }
    const id = `prop_${Date.now().toString(36)}${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const ts = nowIso();
    this.db.db
      .prepare(
        `INSERT INTO agent_proposals
          (id, session_id, tool_call_id, symbol, side, type, quantity, limit_price, rationale,
           status, order_id, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`,
      )
      .run(
        id,
        input.sessionId ?? null,
        input.toolCallId ?? null,
        input.symbol.trim().toUpperCase(),
        input.side,
        input.type,
        input.quantity,
        input.limitPrice ?? null,
        input.rationale ?? null,
        ts,
      );
    return this.get(id);
  }

  list(filter: { sessionId?: string; status?: string; toolCallId?: string }): ProposalDto[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.sessionId) {
      where.push("session_id = ?");
      params.push(filter.sessionId);
    }
    if (filter.toolCallId) {
      where.push("tool_call_id = ?");
      params.push(filter.toolCallId);
    }
    if (filter.status && ["pending", "approved", "dismissed", "expired"].includes(filter.status)) {
      where.push("status = ?");
      params.push(filter.status);
    }
    const sql = `SELECT * FROM agent_proposals ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
                 ORDER BY created_at DESC LIMIT 200`;
    return (this.db.db.prepare(sql).all(...params) as ProposalRow[]).map(toDto);
  }

  get(id: string): ProposalDto {
    const row = this.db.db.prepare("SELECT * FROM agent_proposals WHERE id = ?").get(id) as
      | ProposalRow
      | undefined;
    if (!row) throw new NotFoundException(`Proposal not found: ${id}`);
    return toDto(row);
  }

  /** Approve: place the paper order through the normal risk-checked path, then mark the proposal. */
  async approve(id: string): Promise<{ proposal: ProposalDto; orderId: string; status: string }> {
    const proposal = this.get(id);
    if (proposal.status !== "pending") {
      throw new BadRequestException(`Only pending proposals can be approved; current status: ${proposal.status}`);
    }

    const orderInput = Object.assign(new CreateOrderDto(), {
      symbol: proposal.symbol,
      side: proposal.side,
      type: proposal.type,
      quantity: proposal.quantity,
      ...(proposal.limitPrice !== null ? { limitPrice: proposal.limitPrice } : {}),
    });
    // createOrder runs quote/risk checks and its own transaction; failures leave the proposal pending.
    const order = await this.trading.createOrder(orderInput);

    const ts = nowIso();
    this.db.db
      .prepare(
        "UPDATE agent_proposals SET status = 'approved', order_id = ?, decided_at = ? WHERE id = ? AND status = 'pending'",
      )
      .run(order.id, ts, id);

    return { proposal: this.get(id), orderId: order.id, status: order.status };
  }

  dismiss(id: string): ProposalDto {
    const proposal = this.get(id);
    if (proposal.status !== "pending") {
      throw new BadRequestException(`Only pending proposals can be dismissed; current status: ${proposal.status}`);
    }
    this.db.db
      .prepare("UPDATE agent_proposals SET status = 'dismissed', decided_at = ? WHERE id = ?")
      .run(nowIso(), id);
    return this.get(id);
  }
}
