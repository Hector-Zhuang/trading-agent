import { IsIn, IsNumber, IsOptional, IsString, Max, Min } from "class-validator";

/**
 * Creates a conditional exit rule. Phase 1 supports sell-side exit rules only:
 * stop-loss / take-profit at a fixed price, and a trailing stop defined by a
 * percentage distance from the running peak.
 */
export class CreateConditionalOrderDto {
  @IsIn(["stop_loss", "take_profit", "trailing_stop"])
  kind!: "stop_loss" | "take_profit" | "trailing_stop";

  @IsString()
  symbol!: string;

  @IsNumber({ maxDecimalPlaces: 8 })
  @Min(0.00000001)
  quantity!: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 8 })
  @Min(0.00000001)
  triggerPrice?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.01)
  @Max(99.99)
  trailingPct?: number;
}
