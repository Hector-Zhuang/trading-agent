import { Body, Controller, Get, Param, Post, Query } from "@nestjs/common";
import { CreateOrderDto } from "./dto/create-order.dto";
import { TradingService } from "./trading.service";
import type { AccountDto, OrderDto, PositionDto, TradeDto } from "./trading.models";

@Controller()
export class TradingController {
  constructor(private readonly trading: TradingService) {}

  @Get("account")
  account(): Promise<AccountDto> {
    return this.trading.getAccount();
  }

  @Get("positions")
  positions(): Promise<PositionDto[]> {
    return this.trading.listPositions();
  }

  @Get("orders")
  orders(@Query("status") status?: string): OrderDto[] {
    const allowed = ["open", "filled", "cancelled", "rejected"];
    return this.trading.listOrders(status && allowed.includes(status) ? status : undefined);
  }

  @Get("trades")
  trades(): TradeDto[] {
    return this.trading.listTrades();
  }

  @Post("orders")
  placeOrder(@Body() body: CreateOrderDto): Promise<OrderDto> {
    return this.trading.createOrder(body);
  }

  @Post("orders/:id/cancel")
  cancel(@Param("id") id: string): OrderDto {
    return this.trading.cancelOrder(id);
  }

  @Post("account/reset")
  reset(): AccountDto {
    return this.trading.resetAccount();
  }
}
