import React from 'react';
import { theme } from 'antd';

/** `**bold**` and `code` inside one line. */
function inline(text: string): React.ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean).map((part, i) => {
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) return <strong key={i} style={{ fontWeight: 700 }}>{part.slice(2, -2)}</strong>;
    if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) return <code key={i}>{part.slice(1, -1)}</code>;
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

type Block =
  | { type: 'text' | 'heading'; lines: string[] }
  | { type: 'bullets' | 'numbers'; lines: string[]; start?: number }
  | { type: 'table'; head: string[]; rows: string[][] };

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
const RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function parse(markdown: string): Block[] {
  const blocks: Block[] = [];
  const lines = markdown.replace(/\r/g, '').split('\n');
  let open = false;
  const add = (type: 'text' | 'bullets' | 'numbers', line: string, start?: number) => {
    const last = blocks[blocks.length - 1];
    if (open && last && last.type === type) (last as { lines: string[] }).lines.push(line);
    else blocks.push({ type, lines: [line], start } as Block);
    open = true;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) { open = false; continue; }
    if (line.includes('|') && RULE.test(lines[i + 1] ?? '') && lines[i + 1].includes('-')) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(cells(lines[i]));
      i -= 1;
      blocks.push({ type: 'table', head, rows });
      open = false;
      continue;
    }
    const heading = line.match(/^#{1,6}\s+(.*)/);
    const bullet = line.match(/^\s*[-*•]\s+(.*)/);
    const numbered = line.match(/^\s*(\d+)[.)]\s+(.*)/);
    if (heading) { blocks.push({ type: 'heading', lines: [heading[1]] }); open = false; }
    else if (bullet) add('bullets', bullet[1]);
    else if (numbered) add('numbers', numbered[2], Number(numbered[1]));
    else add('text', line);
  }
  return blocks;
}

const NUMERIC = /^[*\s]*-?[\d,]+(\.\d+)?\s*(%|[A-Za-z]{1,4})?[*\s]*$/;

/** The small part of Markdown the analyst writes: paragraphs, bold, lists, headings and tables. No HTML is ever inserted. */
const AnalystMarkdown: React.FC<{ text: string }> = ({ text }) => {
  const { token } = theme.useToken();
  const cell: React.CSSProperties = { padding: `${token.paddingXXS}px ${token.paddingXS}px`, borderBottom: `1px solid ${token.colorBorderSecondary}`, whiteSpace: 'nowrap' };
  return (
    <div dir="auto" style={{ display: 'grid', gap: token.marginXS, minWidth: 0, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>
      {parse(text).map((block, i) => {
        if (block.type === 'table') {
          const right = block.head.map((_, c) => block.rows.length > 0 && block.rows.every((r) => !r[c] || NUMERIC.test(r[c])));
          return (
            <div key={i} tabIndex={0} role="region" aria-label="Table in the answer" style={{ overflowX: 'auto' }}>
              <table style={{ borderCollapse: 'collapse', fontSize: token.fontSizeSM, minWidth: '100%' }}>
                <thead><tr>{block.head.map((h, c) => <th key={c} scope="col" style={{ ...cell, fontWeight: 600, color: token.colorTextSecondary, textAlign: right[c] ? 'right' : 'left' }}>{inline(h)}</th>)}</tr></thead>
                <tbody>{block.rows.map((r, n) => <tr key={n}>{block.head.map((_, c) => <td key={c} style={{ ...cell, textAlign: right[c] ? 'right' : 'left' }}>{inline(r[c] ?? '')}</td>)}</tr>)}</tbody>
              </table>
            </div>
          );
        }
        if (block.type === 'heading') return <div key={i} role="heading" aria-level={4} style={{ fontWeight: 700 }}>{inline(block.lines[0])}</div>;
        if (block.type === 'text') return <p key={i} style={{ margin: 0 }}>{block.lines.map((l, n) => <React.Fragment key={n}>{n > 0 && <br />}{inline(l)}</React.Fragment>)}</p>;
        const items = block.lines.map((l, n) => <li key={n}>{inline(l)}</li>);
        const style: React.CSSProperties = { margin: 0, paddingInlineStart: token.paddingMD + 2, display: 'grid', gap: token.marginXXS };
        return block.type === 'numbers' ? <ol key={i} start={block.start} style={style}>{items}</ol> : <ul key={i} style={style}>{items}</ul>;
      })}
    </div>
  );
};

export default AnalystMarkdown;
