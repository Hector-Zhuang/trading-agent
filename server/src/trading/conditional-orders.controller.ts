import { Body, Controller, Get, Param, Post, Query } from "@nestjs/common";
import { ConditionalOrdersService } from "./conditional-orders.service";
import { CreateConditionalOrderDto } from "./dto/create-conditional-order.dto";
import type { ConditionalOrderDto, ConditionalStatus } from "./trading.models";

const STATUSES: ConditionalStatus[] = ["active", "triggered", "cancelled", "failed"];

@Controller("conditional-orders")
export class ConditionalOrdersController {
  constructor(private readonly conditionals: ConditionalOrdersService) {}

  @Get()
  list(@Query("status") status?: string): ConditionalOrderDto[] {
    return this.conditionals.list(
      status && (STATUSES as string[]).includes(status) ? (status as ConditionalStatus) : undefined,
    );
  }

  @Get(":id")
  get(@Param("id") id: string): ConditionalOrderDto {
    return this.conditionals.get(id);
  }

  @Post()
  create(@Body() body: CreateConditionalOrderDto): Promise<ConditionalOrderDto> {
    return this.conditionals.create(body);
  }

  @Post(":id/cancel")
  cancel(@Param("id") id: string): ConditionalOrderDto {
    return this.conditionals.cancel(id);
  }
}
