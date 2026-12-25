import React, { useMemo, useState } from 'react';
import { Button, Dropdown, Table, message, theme } from 'antd';
import { DownloadOutlined, FileExcelOutlined, FilePdfOutlined, PrinterOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import type { AnalystCell, AnalystReply, AnalystTable } from '../../services/aiAssistantService';
import { usePermission } from '../../hooks/usePermission';
import AnalystMarkdown from './AnalystMarkdown';
import { cellText, compareCells, isNumeric } from './analystReply.util';

type Row = Record<string, AnalystCell> & { rowId: number };

const AnswerTable: React.FC<{ table: AnalystTable; compact: boolean }> = ({ table, compact }) => {
  const { token } = theme.useToken();
  const [all, setAll] = useState(false);
  const limit = compact ? 6 : 10;
  const rows = useMemo<Row[]>(() => table.rows.map((r, rowId) => ({ ...r, rowId })), [table.rows]);
  const columns = useMemo<ColumnsType<Row>>(() => table.columns.map((c) => ({
    key: c.key, dataIndex: c.key, title: c.label, align: isNumeric(c) ? 'right' : 'left', showSorterTooltip: false,
    sorter: rows.length > 1 ? (a: Row, b: Row) => compareCells(a[c.key], b[c.key], c) : undefined,
    render: (v: AnalystCell) => isNumeric(c) || c.kind === 'date'
      ? <span style={{ whiteSpace: 'nowrap' }}>{cellText(v, c)}</span>
      : <div style={{ maxWidth: 260, minWidth: String(v ?? '').length > 28 ? 180 : undefined, whiteSpace: String(v ?? '').length > 28 ? 'normal' : 'nowrap' }}>{cellText(v, c)}</div>,
  })), [table.columns, rows.length]);
  const total = Math.max(table.matched ?? 0, rows.length);
  const more = rows.length > limit;
  const count = total > rows.length ? `First ${rows.length} of ${total.toLocaleString('en-US')} rows` : rows.length > 1 ? `${rows.length} rows` : '';
  return (
    <section style={{ minWidth: 0 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: token.marginXS, marginBottom: token.marginXS }}>
        <strong style={{ fontWeight: 600 }}>{table.title}</strong>
        <span style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{count}</span>
      </div>
      <Table<Row>
        size="small" rowKey="rowId" columns={columns} dataSource={rows} scroll={{ x: 'max-content' }}
        // The page size, not a slice, so sorting always looks at every row.
        pagination={more && !all ? { pageSize: limit, current: 1, position: ['none', 'none'] } : false}
        style={{ fontVariantNumeric: 'tabular-nums' }}
        summary={table.totals?.length ? () => (
          <Table.Summary>
            {table.totals!.map((r, i) => (
              <Table.Summary.Row key={i} style={{ background: token.colorFillAlter }}>
                {table.columns.map((c, n) => (
                  <Table.Summary.Cell key={c.key} index={n} align={isNumeric(c) ? 'right' : 'left'}>
                    <strong style={{ whiteSpace: 'nowrap' }}>{r[c.key] == null ? '' : cellText(r[c.key], c)}</strong>
                  </Table.Summary.Cell>
                ))}
              </Table.Summary.Row>
            ))}
          </Table.Summary>
        ) : undefined}
      />
      {more && (
        <Button type="link" size="small" aria-expanded={all} onClick={() => setAll(!all)} style={{ paddingInline: 0, marginTop: token.marginXXS }}>
          {all ? `Show ${limit} rows` : `Show all ${rows.length} rows`}
        </Button>
      )}
    </section>
  );
};

/** Excel, PDF and Print View of one answer, for accounts allowed to export. */
export const AnalystExportMenu: React.FC<{ reply: AnalystReply }> = ({ reply }) => {
  const { can } = usePermission();
  const canExport = can('ai.assistant.export');
  const canPrint = can('ai.assistant.print');
  if (!canExport && !canPrint) return null;
  const items = [
    ...(canExport ? [{ key: 'excel', icon: <FileExcelOutlined />, label: 'Export Excel' }] : []),
    { key: 'pdf', icon: <FilePdfOutlined />, label: 'Export PDF' },
    { key: 'print', icon: <PrinterOutlined />, label: 'Print View' },
  ];
  const run = async (mode: string) => {
    try {
      const { exportAnalystReply } = await import('./analystExport');
      const file = exportAnalystReply(reply, mode as 'excel' | 'pdf' | 'print');
      if (file) message.success(`Downloaded ${file}`);
    } catch {
      message.error('The file could not be created. Try again.');
    }
  };
  return (
    <Dropdown trigger={['click']} menu={{ items, onClick: ({ key }) => void run(key) }}>
      <Button size="small" type="text" icon={<DownloadOutlined />}>Export</Button>
    </Dropdown>
  );
};

interface Props {
  reply: AnalystReply;
  /** Tighter layout for the floating window. */
  compact?: boolean;
  /** Asks a suggested follow-up. Leave it out to hide the suggestions. */
  onAsk?: (question: string) => void;
  /** Buttons next to the time of the lookup. */
  actions?: React.ReactNode;
}

/** One analyst answer: what was counted, the written answer, key figures, tables, and where to go next. */
const AnalystAnswer: React.FC<Props> = ({ reply, compact = false, onAsk, actions }) => {
  const { token } = theme.useToken();
  const muted: React.CSSProperties = { color: token.colorTextSecondary, fontSize: token.fontSizeSM };
  const tone = { good: token.colorSuccessText, warn: token.colorWarningText, bad: token.colorErrorText };
  const looked = reply.tools.length > 0;
  return (
    <article style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: compact ? token.margin : token.marginLG, color: token.colorText }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: token.marginXS }}>
        {looked && (
          <header>
            <div role="heading" aria-level={3} style={{ fontWeight: 700, fontSize: compact ? token.fontSize : token.fontSizeLG }}>{reply.title}</div>
            <div style={muted}>{[reply.scope, reply.period === 'Now' ? 'now' : reply.period].filter(Boolean).join(', ')}</div>
          </header>
        )}
        <AnalystMarkdown text={reply.answer} />
      </div>

      {reply.kpis.length > 0 && (
        <dl style={{
          display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${compact ? 140 : 180}px, 1fr))`, gap: `${token.margin}px ${token.marginLG}px`, margin: 0,
          paddingBlock: token.padding, borderBlock: `1px solid ${token.colorBorderSecondary}`, fontVariantNumeric: 'tabular-nums',
        }}>
          {reply.kpis.map((k, i) => (
            <div key={i} style={{ minWidth: 0 }}>
              <dt style={{ ...muted, fontWeight: 600, textTransform: 'uppercase' }}>{k.label}</dt>
              <dd style={{ margin: 0, fontWeight: 700, fontSize: compact ? token.fontSizeLG : token.fontSizeHeading4, lineHeight: token.lineHeightHeading4, overflowWrap: 'anywhere', color: k.tone ? tone[k.tone] : token.colorText }}>{k.value}</dd>
              {k.hint && <dd style={{ ...muted, margin: 0 }}>{k.hint}</dd>}
            </div>
          ))}
        </dl>
      )}

      {reply.tables.map((t, i) => <AnswerTable key={i} table={t} compact={compact} />)}

      {reply.notes.length > 0 && (
        <ul style={{ ...muted, margin: 0, paddingInlineStart: token.padding }}>
          {reply.notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}

      {(looked || actions) && (
        <footer style={{ ...muted, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: token.marginXS }}>
          <span>{looked ? `ERP data as of ${reply.asOf}` : ''}{reply.engine === 'llm' && reply.model ? `${looked ? '. ' : ''}Written by ${reply.model}` : ''}</span>
          {actions && <span style={{ display: 'inline-flex', flexWrap: 'wrap', marginInlineStart: 'auto' }}>{actions}</span>}
        </footer>
      )}

      {onAsk && reply.suggestions.length > 0 && (
        <div role="group" aria-label="Follow-up questions" style={{ display: 'flex', flexWrap: 'wrap', gap: token.marginXS }}>
          {reply.suggestions.map((s) => (
            <Button key={s} size="small" shape="round" onClick={() => onAsk(s)} style={{ height: 'auto', paddingBlock: token.paddingXXS, whiteSpace: 'normal', textAlign: 'start' }}>{s}</Button>
          ))}
        </div>
      )}
    </article>
  );
};

export default AnalystAnswer;
