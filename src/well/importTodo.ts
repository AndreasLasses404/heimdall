// One-time import of docs/TODO.md into Urd's Well: each open top-level checkbox item becomes a card.

const ITEM = /^- \[ \] (.*)$/;
const DONE_ITEM = /^- \[[xX]\] /;
const SECTION = /^## (.+)$/;
const BOLD_LEAD = /^\*\*(.+?)\*\*\s*(.*)$/;
const MAX_TITLE = 200;

function splitLead(line: string): { title: string; rest: string } {
  const bold = BOLD_LEAD.exec(line);
  if (bold) return { title: bold[1]!.replace(/\.$/, ''), rest: bold[2]!.trim() };
  const dot = line.indexOf('. ');
  return dot === -1
    ? { title: line.replace(/\.$/, ''), rest: '' }
    : { title: line.slice(0, dot), rest: line.slice(dot + 2).trim() };
}

export function parseTodo(markdown: string): Array<{ title: string; notes: string }> {
  const items: Array<{ title: string; notes: string }> = [];
  let section = '';
  let current: { title: string; lines: string[] } | undefined;
  const flush = () => {
    if (!current) return;
    while (current.lines.at(-1) === '') current.lines.pop();
    const body = current.lines.join('\n');
    items.push({ title: current.title.slice(0, MAX_TITLE), notes: body ? `From: ${section}\n\n${body}` : `From: ${section}` });
    current = undefined;
  };
  for (const line of markdown.split('\n')) {
    const heading = SECTION.exec(line);
    const item = ITEM.exec(line);
    if (heading || item || DONE_ITEM.test(line) || line.startsWith('#')) flush();
    if (heading) { section = heading[1]!.trim(); continue; }
    if (item) {
      const { title, rest } = splitLead(item[1]!.trim());
      current = { title, lines: rest ? [rest] : [] };
      continue;
    }
    if (!current) continue;
    if (line.startsWith('  ')) current.lines.push(line.slice(2));
    else if (line.trim() === '') current.lines.push('');
    else flush(); // unindented prose ends the item
  }
  flush();
  return items;
}
