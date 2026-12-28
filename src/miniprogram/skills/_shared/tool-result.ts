export interface ToolTextContent {
  readonly type: 'text';
  readonly text: string;
}

export interface ToolResult {
  readonly isError: boolean;
  readonly content: readonly ToolTextContent[];
  readonly structuredContent: Readonly<Record<string, unknown>>;
}

export function textContent(text: string): ToolTextContent {
  return { type: 'text', text };
}
