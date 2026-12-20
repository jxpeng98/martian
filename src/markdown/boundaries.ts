// Notion XML spans several CommonMark nodes. Match only complete delimiter
// lines outside code/math and keep the outermost container indivisible.
export const containerLine =
  /^[ \t]*<(\/?)(callout|toggle|quote|ul|ol|li|todo)(?:[ \t]+[^<>\n]*)?>[ \t]*\r?$/gm;

export function containerRanges(
  source: string,
  literals: Array<[number, number]> = [],
): Array<[number, number]> | undefined {
  const stack: string[] = [];
  const ranges: Array<[number, number]> = [];
  let start = 0,
    i = 0;
  for (const match of source.matchAll(containerLine)) {
    const at = match.index!;
    while (literals[i] && literals[i][1] <= at) i++;
    if (literals[i]?.[0] <= at) continue;
    if (!match[1]) {
      if (!stack.length) start = at;
      stack.push(match[2]);
    } else {
      if (match[2] !== stack.pop()) return;
      if (!stack.length) ranges.push([start, at + match[0].length]);
    }
  }
  return stack.length ? undefined : ranges;
}
