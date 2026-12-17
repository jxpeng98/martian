// Keep this conversion unchanged so a stored v1 local hash remains comparable.
export function normalizeListIndentation(markdown: string): string {
  const indentationLevels = [0];
  let fenceCharacter: string | undefined;

  return normalizeLineEndings(markdown)
    .split('\n')
    .map(line => {
      const fence = line.match(/^\s*(`{3,}|~{3,})/);
      if (fence) {
        if (!fenceCharacter) {
          fenceCharacter = fence[1][0];
        } else if (fence[1][0] === fenceCharacter) {
          fenceCharacter = undefined;
        }
        return line;
      }
      if (fenceCharacter) {
        return line;
      }

      const item = line.match(/^([ \t]*)([-+*]|\d+[.)])([ \t]+)(.*)$/);
      if (!item) {
        return line;
      }

      const indentation = indentationWidth(item[1]);
      while (
        indentationLevels.length > 1 &&
        indentation < indentationLevels[indentationLevels.length - 1]
      ) {
        indentationLevels.pop();
      }
      if (indentation > indentationLevels[indentationLevels.length - 1]) {
        indentationLevels.push(indentation);
      }

      return `${'\t'.repeat(indentationLevels.length - 1)}${item[2]} ${item[4]}`;
    })
    .join('\n');
}

function normalizeLineEndings(markdown: string): string {
  return markdown.replace(/\r\n?/g, '\n');
}

function indentationWidth(indentation: string): number {
  let width = 0;
  for (const character of indentation) {
    width += character === '\t' ? 4 : 1;
  }
  return width;
}
