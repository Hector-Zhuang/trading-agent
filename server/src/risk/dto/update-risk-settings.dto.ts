import { IsBoolean, IsNumber, IsOptional, Max, Min } from "class-validator";

export class UpdateRiskSettingsDto {
  @IsOptional()
  @IsBoolean()
  killSwitch?: boolean;

  @IsOptional()
  @IsBoolean()
  automationEnabled?: boolean;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(1_000_000)
  maxOrderNotional?: number;

  /** 0 disables the daily-loss circuit breaker; otherwise a positive percentage. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(100)
  maxDailyLossPct?: number;
}
