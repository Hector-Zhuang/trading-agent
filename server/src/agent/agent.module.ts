import { Module } from "@nestjs/common";
import { TradingModule } from "../trading/trading.module";
import { AgentChatService } from "./agent-chat.service";
import { AgentController } from "./agent.controller";
import { ProposalsService } from "./proposals.service";

@Module({
  imports: [TradingModule],
  controllers: [AgentController],
  providers: [ProposalsService, AgentChatService],
})
export class AgentModule {}
