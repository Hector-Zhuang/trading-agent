import { Body, Controller, Get, Post, Patch } from "@nestjs/common";
import { UpdateRiskSettingsDto } from "./dto/update-risk-settings.dto";
import { RiskService } from "./risk.service";
import type { RiskStatusDto } from "./risk.models";

@Controller("risk")
export class RiskController {
  constructor(private readonly risk: RiskService) {}

  @Get("status")
  status(): RiskStatusDto {
    return this.risk.getStatus();
  }

  @Patch("settings")
  update(@Body() body: UpdateRiskSettingsDto): RiskStatusDto {
    return this.risk.update(body);
  }

  @Post("circuit/reset")
  resetCircuit(): RiskStatusDto {
    return this.risk.resetCircuit();
  }
}
