import { Body, Controller, Get, Headers, Param, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { AutomationService } from "../automation/automation.service";
import { CreateAutomationStrategyDto } from "../automation/dto/automation-strategy.dto";
import { AgentChatService } from "./agent-chat.service";
import { ProposalsService } from "./proposals.service";
import { ChatDto, CreateProposalDto } from "./dto";

@Controller("agent")
export class AgentController {
  constructor(
    private readonly chatService: AgentChatService,
    private readonly proposals: ProposalsService,
    private readonly automation: AutomationService,
  ) {}

  /** Server-Sent Events bridge to the real TradingAgents headless engine. */
  @Post("chat")
  chat(@Body() dto: ChatDto, @Res() res: Response): void {
    this.chatService.stream(dto, res);
  }

  /** Called by the CLI paper_trade tool (shared agent token required). */
  @Post("proposals")
  createProposal(
    @Headers("x-agent-token") token: string | undefined,
    @Body() dto: CreateProposalDto,
  ) {
    this.proposals.verifyToken(token);
    return this.proposals.create(dto);
  }

  /** Agent-created automation is always a paused draft; enabling it stays a user action in the UI. */
  @Get("automation/strategies")
  listAutomationStrategies(@Headers("x-agent-token") token: string | undefined) {
    this.proposals.verifyToken(token);
    return this.automation.list();
  }

  @Post("automation/strategies")
  createAutomationStrategy(
    @Headers("x-agent-token") token: string | undefined,
    @Body() body: CreateAutomationStrategyDto,
  ) {
    this.proposals.verifyToken(token);
    return this.automation.create({ ...body, enabled: false });
  }

  @Get("proposals")
  listProposals(
    @Query("sessionId") sessionId?: string,
    @Query("status") status?: string,
    @Query("toolCallId") toolCallId?: string,
  ) {
    return this.proposals.list({ sessionId, status, toolCallId });
  }

  /** Human approval: place the paper order and mark the proposal approved. */
  @Post("proposals/:id/approve")
  approve(@Param("id") id: string) {
    return this.proposals.approve(id);
  }

  /** Manual context compaction for the current web session. */
  @Post("sessions/:id/compact")
  compact(@Param("id") id: string) {
    return this.chatService.compact(id);
  }

  @Post("proposals/:id/dismiss")
  dismiss(@Param("id") id: string) {
    return this.proposals.dismiss(id);
  }
}
