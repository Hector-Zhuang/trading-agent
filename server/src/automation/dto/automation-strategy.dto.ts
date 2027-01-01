import { IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Max, Min } from "class-validator";

export class CreateAutomationStrategyDto {
  @IsIn(["dca", "rebalance"])
  kind!: "dca" | "rebalance";

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsInt()
  @Min(5)
  @Max(2_592_000)
  runEverySeconds!: number;

  @IsObject()
  params!: Record<string, unknown>;
}

export class UpdateAutomationStrategyDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(2_592_000)
  runEverySeconds?: number;

  @IsOptional()
  @IsObject()
  params?: Record<string, unknown>;
}
