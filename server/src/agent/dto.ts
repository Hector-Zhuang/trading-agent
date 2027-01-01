import { IsIn, IsNumber, IsOptional, IsString, MaxLength, Min } from "class-validator";

/** Body of POST /api/agent/chat (SSE). */
export class ChatDto {
  @IsString()
  @MaxLength(8_000)
  question!: string;

  /** CLI session id returned by the first stream's `meta` event; resumes multi-turn context. */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  resumeSessionId?: string;
}

/** Body of POST /api/agent/proposals, called by the CLI `paper_trade` tool. */
export class CreateProposalDto {
  @IsString()
  @MaxLength(24)
  symbol!: string;

  @IsIn(["buy", "sell"])
  side!: "buy" | "sell";

  @IsIn(["market", "limit"])
  type!: "market" | "limit";

  @IsNumber({ maxDecimalPlaces: 8 })
  @Min(0.00000001)
  quantity!: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0.00000001)
  limitPrice?: number;

  @IsOptional()
  @IsString()
  @MaxLength(600)
  rationale?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  toolCallId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  sessionId?: string;
}
