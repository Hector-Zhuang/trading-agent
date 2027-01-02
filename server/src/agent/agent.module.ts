import { Module } from "@nestjs/common";
import { AutomationModule } from "../automation/automation.module";
import { TradingModule } from "../trading/trading.module";
import { AgentChatService } from "./agent-chat.service";
import { AgentController } from "./agent.controller";
import { ProposalsService } from "./proposals.service";

@Module({
  imports: [TradingModule, AutomationModule],
  controllers: [AgentController],
  providers: [ProposalsService, AgentChatService],
})
export class AgentModule {}
