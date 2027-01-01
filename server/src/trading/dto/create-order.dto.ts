import { IsIn, IsNumber, IsOptional, IsString, Min } from "class-validator";

export class CreateOrderDto {
  @IsString()
  symbol!: string;

  @IsIn(["buy", "sell"])
  side!: "buy" | "sell";

  @IsIn(["market", "limit"])
  type!: "market" | "limit";

  @IsNumber({ maxDecimalPlaces: 8 })
  @Min(0.00000001)
  quantity!: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 8 })
  @Min(0.00000001)
  limitPrice?: number;
}
