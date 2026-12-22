/** `\s` of a JavaScript pattern: white space and line ends. */
const isSpace = (c: string): boolean => c.trim().length === 0;

/**
 * The text inside a code fence that opens the text (three backticks, an optional language, a line end) and closes it
 * (a line end, three backticks, then only white space), else undefined. It returns what
 * `/^```[\w-]*\s*\n([\s\S]*?)\n```\s*$/.exec(text)?.[1]` returned, in one pass.
 */
export function fencedBody(text: string): string | undefined {
  if (!text.startsWith("```")) return undefined;
  // The closing fence is the last three characters that are not white space, after a line end.
  let last = text.length;
  while (last > 0 && isSpace(text[last - 1]!)) last--;
  const close = last - 4;
  if (close < 3 || text[close] !== "\n" || !text.endsWith("```", last)) return undefined;
  // The opening line: the language, white space, and the last line end in that white space that leaves room for the close.
  let at = 3;
  while (at < text.length && /[\w-]/.test(text[at]!)) at++;
  let open = -1;
  for (let i = at; i < close && isSpace(text[i]!); i++) if (text[i] === "\n") open = i;
  if (open < 0) return undefined;
  return text.slice(open + 1, close);
}
