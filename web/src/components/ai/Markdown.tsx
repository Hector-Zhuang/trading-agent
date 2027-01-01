import { Streamdown } from "streamdown";
import "streamdown/styles.css";

interface MarkdownProps {
  text: string;
  /** While true, incomplete code fences / emphasis are tolerated and a caret may show. */
  streaming?: boolean;
}

/**
 * AI-message Markdown renderer. Uses Streamdown (the renderer recommended by the
 * shadcn AI Elements Message pattern): GFM, syntax highlighting, safe HTML
 * sanitization and streaming-friendly incremental parsing.
 */
export function Markdown({ text, streaming = false }: MarkdownProps) {
  return (
    <div className="ai-markdown">
      <Streamdown
        mode={streaming ? "streaming" : "static"}
        parseIncompleteMarkdown
        codeBlockMaxHeight={360}
        tableMaxHeight={320}
      >
        {text}
      </Streamdown>
    </div>
  );
}
