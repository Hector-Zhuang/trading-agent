import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from "@nestjs/common";
import { AutomationService } from "./automation.service";
import { CreateAutomationStrategyDto, UpdateAutomationStrategyDto } from "./dto/automation-strategy.dto";
import type { AutomationRunDto, AutomationStrategyDto } from "./automation.models";

@Controller("automation")
export class AutomationController {
  constructor(private readonly automation: AutomationService) {}

  @Get("strategies")
  listStrategies(): AutomationStrategyDto[] {
    return this.automation.list();
  }

  @Post("strategies")
  createStrategy(@Body() body: CreateAutomationStrategyDto): AutomationStrategyDto {
    return this.automation.create(body);
  }

  @Patch("strategies/:id")
  updateStrategy(
    @Param("id") id: string,
    @Body() body: UpdateAutomationStrategyDto,
  ): AutomationStrategyDto {
    return this.automation.update(id, body);
  }

  @Delete("strategies/:id")
  removeStrategy(@Param("id") id: string): { ok: true; id: string } {
    return this.automation.remove(id);
  }

  @Post("strategies/:id/run")
  runNow(@Param("id") id: string): Promise<AutomationRunDto> {
    return this.automation.runStrategy(id, "manual");
  }

  @Get("runs")
  listRuns(
    @Query("strategyId") strategyId?: string,
    @Query("limit") limit?: string,
  ): AutomationRunDto[] {
    const parsed = limit ? Math.min(200, Math.max(1, Number.parseInt(limit, 10) || 100)) : 100;
    return this.automation.listRuns(strategyId, parsed);
  }
}
