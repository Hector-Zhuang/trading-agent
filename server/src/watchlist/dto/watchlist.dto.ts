import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, Matches } from "class-validator";

// Accept either case; WatchlistService.normalizeSymbol() canonicalizes before
// persistence (uppercase, BRK.B -> BRK-B).
const SYMBOL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.\-]{0,23}$/;
const SOURCES = ["seed", "migration", "manual", "agent"] as const;

export class AddWatchlistDto {
  @IsString()
  @Matches(SYMBOL_PATTERN, { message: "symbol must be a valid ticker (letters/digits, optional . or - suffix)" })
  symbol!: string;

  @IsOptional()
  @IsIn(SOURCES)
  source?: (typeof SOURCES)[number];
}

export class BulkWatchlistDto {
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  symbols!: string[];

  @IsOptional()
  @IsIn(SOURCES)
  source?: (typeof SOURCES)[number];
}
