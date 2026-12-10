/** Render the workbook's headings, lists and inline emphasis. All source text is escaped. */
export function infoMarkdown(text, escape) {
  const inline = (line) =>
    line
      .split(/(`[^`]+?`|\*\*[^*]+?\*\*)/)
      .map((part, i) =>
        i % 2 === 0
          ? escape(part)
          : part.startsWith('`')
            ? `<code>${escape(part.slice(1, -1))}</code>`
            : `<strong>${escape(part.slice(2, -2))}</strong>`,
      )
      .join('');
  const blocks = [];
  let lines = [];
  let kind = '';
  const flush = () => {
    if (kind === 'p') blocks.push(`<p>${lines.map(inline).join('<br>')}</p>`);
    if (kind === 'ul' || kind === 'ol')
      blocks.push(`<${kind}>${lines.map((line) => `<li>${inline(line)}</li>`).join('')}</${kind}>`);
    lines = [];
    kind = '';
  };
  for (const line of text.split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    if (!line.trim() || heading) {
      flush();
      if (heading) blocks.push(`<h4>${inline(heading[1])}</h4>`);
      continue;
    }
    const bullet = /^\s*([-*]|\d+\.)\s+(.+)$/.exec(line);
    const next = bullet ? (/^\d/.test(bullet[1]) ? 'ol' : 'ul') : 'p';
    if (next !== kind) flush();
    kind = next;
    lines.push(bullet?.[2] ?? line);
  }
  flush();
  return blocks.join('');
}
