import React, { useMemo, useState } from 'react';
import { Button, Card, Empty, Modal, Space, Tabs, Tag, Tooltip, theme } from 'antd';
import { ApartmentOutlined, CalendarOutlined, EyeOutlined, PrinterOutlined, WhatsAppOutlined } from '@ant-design/icons';
import { getCompanyName, getCompanyNameHtml } from '../../utils/companyProfile';
import { renderWhatsAppTemplate } from '../../utils/whatsappSettingsStore';
import { useDowntimeBreakdowns } from '../../pages/production/entries/analyticsData';
import { downtimeTree, hoursFixed, remarksSummary, type DateNode } from '../../pages/production/entries/analyticsModel';
import { labelCellStyle, numCellStyle } from '../../pages/production/entries/analyticsUi';
import { round2 } from '../../pages/production/entries/downtimeHours';
import { stageKey } from './downtime';
import { stageLabel, type TimeRecord } from './model';

function escapeText(value: string) {
  const span = document.createElement('span');
  span.textContent = value;
  return span.innerHTML;
}

// The register renders this section inline in DowntimeAnalytics. Use its shared
// tree and breakdowns on the applied snapshot, including days with no stops.
export function DateWiseSummary({ times, stage }: { times: TimeRecord[]; stage?: string }) {
  const { token } = theme.useToken();
  const scoped = useMemo(() => times.filter(row => !stage || stageKey(row) === stage), [times, stage]);
  const rows = useMemo(() => scoped.map(row => row.source), [scoped]);
  const { linesById } = useDowntimeBreakdowns(rows, true);
  const tree = useMemo(() => {
    const days = downtimeTree(rows, linesById);
    // The register groups plain "Packing" and "Spoke Packing" together. Split only
    // that group on mixed days, retaining the register's time and reason rollups.
    const cable = new Set(scoped.filter(r => r.division === 'DIV-002-CCD').map(r => r.source));
    if (!cable.size) return days;
    return days.map(day => ({
      ...day,
      departments: day.departments.flatMap(dept => {
        const label = stageLabel('DIV-002-CCD', dept.department);
        if (label === dept.department) return [dept];
        const logs = dept.machines.flatMap(m => m.logs);
        const packing = logs.filter(log => cable.has(log));
        if (!packing.length) return [dept];
        const split = packing.length !== logs.length;
        const group = split ? downtimeTree(packing, linesById)[0].departments[0] : dept;
        const spoke = split ? downtimeTree(logs.filter(log => !cable.has(log)), linesById)[0].departments : [];
        return [...spoke, { ...group, key: label, department: label,
          machines: group.machines.map(m => ({ ...m, key: label + '|' + m.key, department: label })) }];
      }),
    }));
  }, [rows, scoped, linesById]);
  const [dateKey, setDateKey] = useState<string | null>(null);
  const selectedDateNode = tree.find(day => day.key === dateKey);

  const [modalDeptTab, setModalDeptTab] = useState<string>('ALL');

  const handleWhatsAppShare = (node: DateNode | null) => {
    if (!node) return;
    const totalTime = round2(node.runningHours + node.downtimeHours);
    const dtPct = totalTime > 0 ? (node.downtimeHours / totalTime) * 100 : 0;

    const deptLines = node.departments
      .map(
        (d) =>
          `• *${d.department}*: Run ${hoursFixed(d.runningHours)}h | Down ${hoursFixed(d.downtimeHours)}h | Top: ${d.topReason}`,
      )
      .join('\n');

    const msg = renderWhatsAppTemplate('[PROD-DT]', {
      company: getCompanyName(),
      date: node.date,
      weekday: node.weekday,
      running_hours: `${hoursFixed(node.runningHours)}h`,
      downtime_hours: `${hoursFixed(node.downtimeHours)}h`,
      total_time: `${hoursFixed(totalTime)}h`,
      downtime_rate: `${hoursFixed(dtPct, 1)}%`,
      top_reason: node.topReason || '—',
      department_rows: deptLines || 'No breakdown recorded.',
    });

    window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
  };

  const handlePrintDate = (node: DateNode | null) => {
    if (!node) return;
    const totalTime = round2(node.runningHours + node.downtimeHours);
    const dtPct = totalTime > 0 ? (node.downtimeHours / totalTime) * 100 : 0;

    // Print on white paper even when the dashboard uses a dark palette.
    const paper = theme.getDesignToken();
    let deptHtml = '';
    for (const dept of node.departments) {
      let machinesHtml = '';
      for (const m of dept.machines) {
        const mTotal = round2(m.runningHours + m.downtimeHours);
        const mPct = mTotal > 0 ? (m.downtimeHours / mTotal) * 100 : 0;
        const reasons = m.reasons.map((r) => `${hoursFixed(r.hours)}h ${r.reason}`).join(' | ') || '—';
        const remarks = m.remarks.join('; ') || '—';
        machinesHtml += `
          <tr>
            <td style="padding: 6px 8px; border: 1px solid ${paper.colorBorderSecondary}; font-weight: 600;">${escapeText(m.machine)}</td>
            <td style="padding: 6px 8px; border: 1px solid ${paper.colorBorderSecondary}; text-align: right; color: ${paper.colorSuccessText}; font-weight: 600;">${hoursFixed(m.runningHours)}h</td>
            <td style="padding: 6px 8px; border: 1px solid ${paper.colorBorderSecondary}; text-align: right; font-weight: 700; color: ${paper.colorErrorText};">${hoursFixed(m.downtimeHours)}h</td>
            <td style="padding: 6px 8px; border: 1px solid ${paper.colorBorderSecondary}; text-align: right;">${hoursFixed(mTotal)}h</td>
            <td style="padding: 6px 8px; border: 1px solid ${paper.colorBorderSecondary}; text-align: right; font-weight: 600;">${hoursFixed(mPct, 1)}%</td>
            <td style="padding: 6px 8px; border: 1px solid ${paper.colorBorderSecondary};">${escapeText(reasons)}</td>
            <td style="padding: 6px 8px; border: 1px solid ${paper.colorBorderSecondary}; font-size: 11px; color: ${paper.colorTextSecondary};">${escapeText(remarks)}</td>
          </tr>
        `;
      }
      deptHtml += `
        <div style="margin-top: 14px;">
          <div style="background: ${paper.colorFillAlter}; padding: 6px 10px; font-weight: 700; font-size: 13px; border: 1px solid ${paper.colorBorder}; border-bottom: none; display: flex; justify-content: space-between;">
            <span>${escapeText(dept.department)}</span>
            <span>Run: ${hoursFixed(dept.runningHours)}h | Down: ${hoursFixed(dept.downtimeHours)}h | Top: ${escapeText(dept.topReason)}</span>
          </div>
          <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
            <thead>
              <tr style="background: ${paper.colorFillAlter};">
                <th style="padding: 6px 8px; border: 1px solid ${paper.colorBorder}; text-align: left;">Machine</th>
                <th style="padding: 6px 8px; border: 1px solid ${paper.colorBorder}; text-align: right;">Run (RT)</th>
                <th style="padding: 6px 8px; border: 1px solid ${paper.colorBorder}; text-align: right;">Down (DT)</th>
                <th style="padding: 6px 8px; border: 1px solid ${paper.colorBorder}; text-align: right;">Total</th>
                <th style="padding: 6px 8px; border: 1px solid ${paper.colorBorder}; text-align: right;">DT %</th>
                <th style="padding: 6px 8px; border: 1px solid ${paper.colorBorder}; text-align: left;">Breakdown Reasons</th>
                <th style="padding: 6px 8px; border: 1px solid ${paper.colorBorder}; text-align: left;">Operational Remarks</th>
              </tr>
            </thead>
            <tbody>
              ${machinesHtml}
            </tbody>
          </table>
        </div>
      `;
    }

    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>PWI Downtime Report - ${escapeText(node.date)}</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 20px; color: ${paper.colorText}; }
          @page { size: A4 landscape; margin: 10mm; }
          @media print { body { padding: 0; } }
        </style>
      </head>
      <body>
        <div style="display: flex; justify-content: space-between; border-bottom: 2px solid ${paper.colorText}; padding-bottom: 8px;">
          <div>
            <h2 style="margin: 0; font-size: 18px; text-transform: uppercase;">${getCompanyNameHtml()}</h2>
            <div style="font-size: 13px; font-weight: 600; color: ${paper.colorTextSecondary};">Daily Production Shift & Downtime Audit</div>
          </div>
          <div style="text-align: right;">
            <div style="font-size: 16px; font-weight: 700;">Date: ${escapeText(node.date)} (${escapeText(node.weekday)})</div>
            <div style="font-size: 11px; color: ${paper.colorTextSecondary};">Printed: ${new Date().toLocaleString('en-GB', { timeZone: 'Asia/Karachi' }) + ' PKT'}</div>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-top: 12px; background: ${paper.colorFillAlter}; border: 1px solid ${paper.colorBorderSecondary}; padding: 8px 12px; border-radius: 6px;">
          <div><span style="font-size: 10px; color: ${paper.colorTextSecondary}; text-transform: uppercase;">Total Running Time (RT)</span><br/><b style="font-size: 15px; color: ${paper.colorSuccessText};">${hoursFixed(node.runningHours)}h</b></div>
          <div><span style="font-size: 10px; color: ${paper.colorTextSecondary}; text-transform: uppercase;">Total Downtime (DT)</span><br/><b style="font-size: 15px; color: ${paper.colorErrorText};">${hoursFixed(node.downtimeHours)}h</b></div>
          <div><span style="font-size: 10px; color: ${paper.colorTextSecondary}; text-transform: uppercase;">Total Shift Time</span><br/><b style="font-size: 15px;">${hoursFixed(totalTime)}h</b></div>
          <div><span style="font-size: 10px; color: ${paper.colorTextSecondary}; text-transform: uppercase;">Downtime Rate</span><br/><b style="font-size: 15px; color: ${paper.colorErrorText};">${hoursFixed(dtPct, 1)}%</b></div>
        </div>

        ${deptHtml}
      </body>
      </html>
    `;

    const printFrame = document.createElement('iframe');
    printFrame.style.position = 'fixed';
    printFrame.style.right = '0';
    printFrame.style.bottom = '0';
    printFrame.style.width = '0';
    printFrame.style.height = '0';
    printFrame.style.border = '0';
    document.body.appendChild(printFrame);

    const doc = printFrame.contentWindow?.document;
    if (doc) {
      doc.open();
      doc.write(html);
      doc.close();
      setTimeout(() => {
        printFrame.contentWindow?.focus();
        printFrame.contentWindow?.print();
        setTimeout(() => {
          printFrame.remove();
        }, 1000);
      }, 350);
    }
  };

  const rateStyle = (rate: number, warning: number) => ({
    margin: 0, fontSize: 11,
    color: rate > 25 ? token.colorErrorText : rate > warning ? token.colorWarningText : token.colorSuccessText,
    background: rate > 25 ? token.colorErrorBg : rate > warning ? token.colorWarningBg : token.colorSuccessBg,
    borderColor: rate > 25 ? token.colorErrorBorder : rate > warning ? token.colorWarningBorder : token.colorSuccessBorder,
  });

  return <>
    <Card className="pd-surface pd-date-summary" style={{ fontVariantNumeric: 'tabular-nums' }}>
      <style>{`
        .pd-date-summary .dt-date-summary-row:hover { background: ${token.colorFillAlter}; }
        .pd-date-summary table { min-width: 1040px; }
      `}</style>
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: token.colorTextSecondary }}>
            Date-Wise Production & Downtime Summary ({tree.length} {tree.length === 1 ? 'day' : 'days'})
          </div>
          <span style={{ fontSize: 11, color: token.colorTextSecondary }}>
            Select a date or View Details for the department and machine breakdown.
          </span>
        </div>
        <div style={{ overflowX: 'auto', border: '1px solid ' + token.colorBorderSecondary, borderRadius: 6 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead style={{ background: token.colorFillAlter }}>
              <tr>
                <th style={{ ...labelCellStyle, textAlign: 'left', color: token.colorTextSecondary, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', width: 120 }}>Date & Day</th>
                <th style={{ ...numCellStyle, textAlign: 'right', color: token.colorSuccessText, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', width: 95 }}>Running (RT)</th>
                <th style={{ ...numCellStyle, textAlign: 'right', color: token.colorErrorText, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', width: 95 }}>Down (DT)</th>
                <th style={{ ...numCellStyle, textAlign: 'right', color: token.colorTextSecondary, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', width: 95 }}>Total Time</th>
                <th style={{ ...numCellStyle, textAlign: 'right', color: token.colorErrorText, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', width: 80 }}>DT %</th>
                <th style={{ ...numCellStyle, textAlign: 'right', color: token.colorTextSecondary, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', width: 90 }}>Stops</th>
                <th style={{ ...labelCellStyle, textAlign: 'left', color: token.colorTextSecondary, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Active Departments</th>
                <th style={{ ...labelCellStyle, textAlign: 'left', color: token.colorTextSecondary, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', width: 160 }}>Dominant Reason</th>
                <th style={{ ...labelCellStyle, textAlign: 'center', color: token.colorTextSecondary, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', width: 130 }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {tree.map((dayNode) => {
                const dayTotal = round2(dayNode.runningHours + dayNode.downtimeHours);
                const dayRate = dayTotal > 0 ? (dayNode.downtimeHours / dayTotal) * 100 : 0;
                const stoppedMachinesCount = dayNode.departments.reduce(
                  (acc, d) => acc + d.machines.filter((m) => m.downtimeHours > 0).length,
                  0,
                );
                return (
                  <tr
                    key={dayNode.key}
                    style={{
                      borderTop: '1px solid ' + token.colorBorderSecondary,
                      cursor: 'pointer',
                      transition: 'background-color 0.15s ease',
                    }}
                    className="dt-date-summary-row"
                    onClick={() => {
                      setDateKey(dayNode.key);
                      setModalDeptTab('ALL');
                    }}
                  >
                    <td style={{ ...labelCellStyle, whiteSpace: 'nowrap', fontWeight: 600 }}>
                      <CalendarOutlined style={{ marginRight: 6, color: token.colorPrimary }} />
                      {dayNode.date} <span style={{ color: token.colorTextSecondary, fontWeight: 500 }}>· {dayNode.weekday}</span>
                    </td>
                    <td style={{ ...numCellStyle, textAlign: 'right', fontWeight: 600, color: token.colorSuccessText }}>
                      {hoursFixed(dayNode.runningHours)}h
                    </td>
                    <td style={{ ...numCellStyle, textAlign: 'right', fontWeight: 700, color: token.colorErrorText }}>
                      {hoursFixed(dayNode.downtimeHours)}h
                    </td>
                    <td style={{ ...numCellStyle, textAlign: 'right', fontWeight: 600 }}>
                      {hoursFixed(dayTotal)}h
                    </td>
                    <td style={{ ...numCellStyle, textAlign: 'right' }}>
                      <Tag style={rateStyle(dayRate, 10)}>
                        {hoursFixed(dayRate, 1)}%
                      </Tag>
                    </td>
                    <td style={{ ...numCellStyle, textAlign: 'right', color: token.colorTextSecondary }}>
                      {stoppedMachinesCount} machines
                    </td>
                    <td style={labelCellStyle}>
                      <Space wrap size={4}>
                        {dayNode.departments.map((d) => (
                          <Tag key={d.department} style={{ color: token.colorPrimaryText, background: token.colorPrimaryBg, borderColor: token.colorPrimaryBorder, borderRadius: 12, margin: 0, fontSize: 10.5 }}>
                            {d.department}
                          </Tag>
                        ))}
                      </Space>
                    </td>
                    <td style={{ ...labelCellStyle, color: token.colorTextSecondary, fontWeight: 500 }}>
                      {dayNode.topReason}
                    </td>
                    <td style={{ ...labelCellStyle, textAlign: 'center' }}>
                      <Button
                        type="primary"
                        size="small"
                        icon={<EyeOutlined />}
                        onClick={(e) => {
                          e.stopPropagation();
                          setDateKey(dayNode.key);
                          setModalDeptTab('ALL');
                        }}
                        style={{ fontSize: 11.5 }}
                      >
                        View Details
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      {!tree.length && <Empty description="No production entries for the selected filters." />}
    </Card>
    <Modal
      open={!!selectedDateNode}
      onCancel={() => setDateKey(null)}
      footer={null}
      width={1120}
      centered
      destroyOnClose
      styles={{ body: { maxHeight: '82vh', overflowY: 'auto', padding: '16px 20px', fontVariantNumeric: 'tabular-nums' } }}
      title={
        selectedDateNode ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingRight: 28, flexWrap: 'wrap', gap: 8 }}>
            <div>
              <span style={{ fontSize: 16, fontWeight: 700, color: token.colorText }}>
                <CalendarOutlined /> Production & Downtime Details — {selectedDateNode.date} ({selectedDateNode.weekday})
              </span>
              <div style={{ fontSize: 12, color: token.colorTextSecondary, marginTop: 2, fontWeight: 500 }}>
                Detailed Department & Machine Breakdown with live operational remarks
              </div>
            </div>
            <Space wrap>
              <Button
                icon={<WhatsAppOutlined style={{ color: token.colorSuccess }} />}
                onClick={() => handleWhatsAppShare(selectedDateNode)}
                style={{ borderColor: token.colorSuccess, color: token.colorSuccessText, fontWeight: 600 }}
              >
                Share on WhatsApp
              </Button>
              <Button
                icon={<PrinterOutlined />}
                onClick={() => handlePrintDate(selectedDateNode)}
                style={{ fontWeight: 600 }}
              >
                Print View
              </Button>
            </Space>
          </div>
        ) : null
      }
    >
      {selectedDateNode && (
        <div>
          {/* Header KPI Strip inside modal */}
          {(() => {
            const totalTime = round2(selectedDateNode.runningHours + selectedDateNode.downtimeHours);
            const dtRate = totalTime > 0 ? (selectedDateNode.downtimeHours / totalTime) * 100 : 0;
            return (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                  gap: 10,
                  background: token.colorFillAlter,
                  border: '1px solid ' + token.colorBorderSecondary,
                  padding: '10px 14px',
                  borderRadius: 8,
                  marginBottom: 16,
                }}
              >
                <div>
                  <span style={{ fontSize: 10.5, textTransform: 'uppercase', color: token.colorTextSecondary, fontWeight: 600 }}>Running Time (RT)</span>
                  <div style={{ fontSize: 16, fontWeight: 700, color: token.colorSuccessText }}>{hoursFixed(selectedDateNode.runningHours)}h</div>
                </div>
                <div>
                  <span style={{ fontSize: 10.5, textTransform: 'uppercase', color: token.colorTextSecondary, fontWeight: 600 }}>Downtime (DT)</span>
                  <div style={{ fontSize: 16, fontWeight: 700, color: token.colorErrorText }}>{hoursFixed(selectedDateNode.downtimeHours)}h</div>
                </div>
                <div>
                  <span style={{ fontSize: 10.5, textTransform: 'uppercase', color: token.colorTextSecondary, fontWeight: 600 }}>Total Shift Time</span>
                  <div style={{ fontSize: 16, fontWeight: 700, color: token.colorText }}>{hoursFixed(totalTime)}h</div>
                </div>
                <div>
                  <span style={{ fontSize: 10.5, textTransform: 'uppercase', color: token.colorTextSecondary, fontWeight: 600 }}>Downtime Rate</span>
                  <div style={{ fontSize: 16, fontWeight: 700, color: dtRate > 20 ? token.colorErrorText : token.colorWarningText }}>{hoursFixed(dtRate, 1)}%</div>
                </div>
                <div>
                  <span style={{ fontSize: 10.5, textTransform: 'uppercase', color: token.colorTextSecondary, fontWeight: 600 }}>Dominant Reason</span>
                  <div style={{ fontSize: 13, fontWeight: 600, color: token.colorTextSecondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {selectedDateNode.topReason}
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Department Filter Tabs */}
          <div style={{ marginBottom: 12 }}>
            <Tabs
              activeKey={modalDeptTab}
              onChange={setModalDeptTab}
              type="card"
              size="small"
              items={[
                {
                  key: 'ALL',
                  label: `All Departments (${selectedDateNode.departments.length})`,
                },
                ...selectedDateNode.departments.map((dept) => ({
                  key: dept.department,
                  label: `${dept.department} (DT: ${hoursFixed(dept.downtimeHours)}h)`,
                })),
              ]}
            />
          </div>

          {/* Department Sections & Machines Table */}
          {selectedDateNode.departments
            .filter((dept) => modalDeptTab === 'ALL' || dept.department === modalDeptTab)
            .map((dept) => (
              <div key={dept.department} style={{ marginBottom: 18, border: '1px solid ' + token.colorBorderSecondary, borderRadius: 8, overflow: 'hidden' }}>
                <div
                  style={{
                    background: token.colorFillAlter,
                    padding: '8px 14px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    borderBottom: '1px solid ' + token.colorBorderSecondary,
                    fontWeight: 700,
                    fontSize: 13,
                  }}
                >
                  <span>
                    <ApartmentOutlined style={{ marginRight: 6, color: token.colorPrimary }} />
                    {dept.department} Department
                  </span>
                  <Space size={12} style={{ fontSize: 12, fontWeight: 600 }}>
                    <span style={{ color: token.colorSuccessText }}>Run: {hoursFixed(dept.runningHours)}h</span>
                    <span style={{ color: token.colorErrorText }}>Down: {hoursFixed(dept.downtimeHours)}h</span>
                    <span style={{ color: token.colorTextSecondary }}>Top Reason: {dept.topReason}</span>
                  </Space>
                </div>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead style={{ background: token.colorFillAlter }}>
                      <tr>
                        <th style={{ ...labelCellStyle, textAlign: 'left', color: token.colorTextSecondary, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', width: 170 }}>Machine</th>
                        <th style={{ ...numCellStyle, textAlign: 'right', color: token.colorSuccessText, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', width: 90 }}>Run (RT)</th>
                        <th style={{ ...numCellStyle, textAlign: 'right', color: token.colorErrorText, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', width: 90 }}>Down (DT)</th>
                        <th style={{ ...numCellStyle, textAlign: 'right', color: token.colorTextSecondary, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', width: 85 }}>Total</th>
                        <th style={{ ...numCellStyle, textAlign: 'right', color: token.colorErrorText, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', width: 75 }}>DT %</th>
                        <th style={{ ...labelCellStyle, textAlign: 'left', color: token.colorTextSecondary, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Breakdown Reasons</th>
                        <th style={{ ...labelCellStyle, textAlign: 'left', color: token.colorTextSecondary, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Operational Remarks</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dept.machines.map((m) => {
                        const mTotal = round2(m.runningHours + m.downtimeHours);
                        const mRate = mTotal > 0 ? (m.downtimeHours / mTotal) * 100 : 0;
                        return (
                          <tr key={m.key} data-testid="downtime-breakdown-row" style={{ borderTop: '1px solid ' + token.colorBorderSecondary }}>
                            <td style={labelCellStyle}>
                              <b>{m.machine}</b>
                            </td>
                            <td style={{ ...numCellStyle, textAlign: 'right', color: token.colorSuccessText, fontWeight: 600 }}>
                              {hoursFixed(m.runningHours)}h
                            </td>
                            <td style={{ ...numCellStyle, textAlign: 'right', color: token.colorErrorText, fontWeight: 700 }}>
                              {hoursFixed(m.downtimeHours)}h
                            </td>
                            <td style={{ ...numCellStyle, textAlign: 'right', fontWeight: 600 }}>
                              {hoursFixed(mTotal)}h
                            </td>
                            <td style={{ ...numCellStyle, textAlign: 'right' }}>
                              <Tag style={rateStyle(mRate, 0)}>
                                {hoursFixed(mRate, 1)}%
                              </Tag>
                            </td>
                            <td style={labelCellStyle}>
                              <div style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4 }} data-testid="downtime-phrase">
                                {m.reasons.length > 0 ? (
                                  m.reasons.map((r, idx) => (
                                    <Tag key={idx} style={{ color: token.colorWarningText, background: token.colorWarningBg, borderColor: token.colorWarningBorder, margin: 0, fontSize: 11 }}>
                                      {hoursFixed(r.hours)}h {r.reason}
                                    </Tag>
                                  ))
                                ) : (
                                  <span style={{ color: token.colorTextSecondary }}>Clean run</span>
                                )}
                              </div>
                            </td>
                            <td style={{ ...labelCellStyle, color: token.colorTextSecondary }}>
                              <Tooltip title={m.remarks.join(' · ')}>
                                <span>{remarksSummary(m.remarks, 2)}</span>
                              </Tooltip>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
        </div>
      )}
    </Modal>
  </>;
}
