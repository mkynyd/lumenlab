/** Return the optional focus, or null when the message is ordinary chat. */
export function compactCommand(input: { content: string; hiddenPrompt?: string; isQuickTask?: boolean }) {
  if (input.isQuickTask || input.hiddenPrompt) return null;
  const match = /^\/compact(?:\s+([\s\S]+))?$/i.exec(input.content.trim());
  return match ? (match[1] ?? "").trim() : null;
}
