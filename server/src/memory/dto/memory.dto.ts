import { IsString, MaxLength, MinLength } from "class-validator";

// Mirrors MEMORY.noteChars in the CLI contracts so web-written notes obey the same limit the
// engine's save_note tool enforces (the notes are injected into later agent context).
export class CreateMemoryNoteDto {
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  text!: string;
}
