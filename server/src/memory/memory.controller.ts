import { Body, Controller, Get, Post } from "@nestjs/common";
import { CreateMemoryNoteDto } from "./dto/memory.dto";
import { MemoryService } from "./memory.service";

@Controller("agent/memory")
export class MemoryController {
  constructor(private readonly memory: MemoryService) {}

  @Get()
  list() {
    return this.memory.list();
  }

  @Post("notes")
  addNote(@Body() dto: CreateMemoryNoteDto) {
    return this.memory.addNote(dto.text);
  }
}
