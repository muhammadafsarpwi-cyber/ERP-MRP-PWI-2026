import { pktTimestamp } from '../../components/hr/hrScope';
import type { PayrollLine, PayrollRun } from './hrPayrollApi';
import { PAY_TYPE_LABELS } from './hrPayrollApi';

/** Theme colours passed in from `theme.useToken()` so printed pages follow the design tokens. */
export interface PrintPalette {
  colorText: string;
  colorBgContainer: string;
  colorTextSecondary: string;
  colorBorder: string;
  colorFillAlter: string;
  colorPrimary: string;
  fontFamily: string;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const periodLabel = (run: Pick<PayrollRun, 'year' | 'month'>) => `${MONTHS[run.month - 1]} ${run.year}`;

const esc = (v: unknown) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const money = (n: number) => Number(n || 0).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const maskAccount = (v: string | null) => v ? `****${v.slice(-4)}` : '—';

function payslipHtml(run: PayrollRun, line: PayrollLine, companyName: string): string {
  const earnings: Array<[string, number]> = [
    [line.payType === 'PIECE_RATE' ? `Piece pay (${money(line.units)} units)` : `Basic pay (${money(line.paidDays)} of ${money(line.workingDays)} days)`, line.basicPay],
    ...line.allowances.map((a): [string, number] => [a.name, a.amount]),
    ...(line.payType === 'MONTHLY' && line.allowances.length && line.allowancesTotal !== line.allowances.reduce((s, a) => s + a.amount, 0)
      ? [['Allowances pro-rated to paid days', line.allowancesTotal - line.allowances.reduce((s, a) => s + a.amount, 0)] as [string, number]]
      : []),
    [`Overtime (${money(line.overtimeHours)} h)`, line.overtimeAmount],
    ['Other earnings', line.otherEarnings],
  ].filter(([, v]) => v !== 0) as Array<[string, number]>;
  const deductions: Array<[string, number]> = [
    ...line.advanceBreakdown.map((a): [string, number] => [`${a.advanceType === 'LOAN' ? 'Loan' : 'Advance'} installment ${a.refNo}`, a.amount]),
    ['Other deductions', line.otherDeductions],
  ].filter(([, v]) => v !== 0) as Array<[string, number]>;
  const rows = Math.max(earnings.length, deductions.length, 1);
  const body = Array.from({ length: rows }, (_, i) => `
    <tr>
      <td>${esc(earnings[i]?.[0] ?? '')}</td><td class="num">${earnings[i] ? money(earnings[i][1]) : ''}</td>
      <td>${esc(deductions[i]?.[0] ?? '')}</td><td class="num">${deductions[i] ? money(deductions[i][1]) : ''}</td>
    </tr>`).join('');
  return `
  <section class="slip">
    <header>
      <div><div class="company">${esc(companyName)}</div><div class="muted">${esc(periodLabel(run))}</div></div>
      <div class="muted right">${esc(run.runNo)}<br/>${esc(run.divisionName)}<br/>${run.status === 'POSTED' ? 'Posted' : run.status === 'APPROVED' ? 'Approved — awaiting posting' : 'Draft — for review'}</div>
    </header>
    <table class="info">
      <tr><th>Employee</th><td>${esc(line.employeeName)} (${esc(line.employeeCode)})</td><th>Pay Type</th><td>${esc(PAY_TYPE_LABELS[line.payType] ?? line.payType)}</td></tr>
      <tr><th>Department</th><td>${esc(line.departmentName ?? '—')}</td><th>Designation</th><td>${esc(line.designationName ?? '—')}</td></tr>
      <tr><th>Bank</th><td>${esc(line.bankName ?? '—')}</td><th>Account</th><td>${esc(maskAccount(line.bankAccountNo))}</td></tr>
    </table>
    <table class="lines">
      <thead><tr><th>Earnings</th><th class="num">PKR</th><th>Deductions</th><th class="num">PKR</th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot>
        <tr><th>Gross Pay</th><th class="num">${money(line.grossPay)}</th><th>Total Deductions</th><th class="num">${money(line.totalDeductions)}</th></tr>
      </tfoot>
    </table>
    <div class="muted">Generated ${pktTimestamp(new Date())}</div>
    <div class="net">Net Pay: PKR ${money(line.netPay)}</div>
    <div class="sign"><span>Prepared by</span><span>Approved by</span><span>Employee signature</span></div>
  </section>`;
}

/** Opens a print window with one payslip per page. */
export function printPayslips(run: PayrollRun, lines: PayrollLine[], palette: PrintPalette, companyName = 'Payslip'): boolean {
  const win = window.open('', '_blank', 'width=900,height=1000');
  if (!win) return false;
  const p = palette;
  win.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"/><title>Payslips ${esc(run.runNo)}</title>
  <style>
    body { font-variant-numeric: tabular-nums; font-family: ${p.fontFamily}; color: ${p.colorText}; background: ${p.colorBgContainer}; margin: 0; }
    .slip { padding: 28px 32px; page-break-after: always; }
    .slip:last-child { page-break-after: auto; }
    header { display: flex; justify-content: space-between; border-bottom: 2px solid ${p.colorPrimary}; padding-bottom: 8px; margin-bottom: 12px; }
    .company { font-size: 18px; font-weight: 700; }
    .muted { color: ${p.colorTextSecondary}; font-size: 12px; }
    .right { text-align: right; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 12px; }
    .info th { text-align: left; color: ${p.colorTextSecondary}; font-weight: 500; width: 15%; padding: 3px 4px; }
    .info td { padding: 3px 4px; }
    .lines th, .lines td { border: 1px solid ${p.colorBorder}; padding: 5px 6px; }
    .lines thead th, .lines tfoot th { background: ${p.colorFillAlter}; text-align: left; }
    .num { text-align: right; white-space: nowrap; }
    .net { font-size: 16px; font-weight: 700; text-align: right; margin-top: 4px; }
    .sign { display: flex; justify-content: space-between; margin-top: 48px; font-size: 11px; color: ${p.colorTextSecondary}; }
    .sign span { border-top: 1px solid ${p.colorBorder}; padding-top: 4px; width: 28%; text-align: center; }
  </style></head><body>${lines.map((l) => payslipHtml(run, l, companyName)).join('')}
  <script>window.onload = function () { window.print(); };</script></body></html>`);
  win.document.close();
  return true;
}

/** Downloads the payroll register as an Excel workbook (SpreadsheetML, opens in Excel). */
export function exportPayrollToExcel(run: PayrollRun, lines: PayrollLine[]): void {
  const headers = [
    'Employee Code', 'Employee Name', 'Department', 'Designation', 'Pay Type', 'Base Rate', 'Paid Days', 'Units',
    'Basic Pay', 'Allowances', 'Overtime Hours', 'Overtime', 'Other Earnings', 'Gross Pay',
    'Advance / Loan Deductions', 'Other Deductions', 'Total Deductions', 'Net Pay', 'Bank', 'Account No',
  ];
  const cell = (v: unknown) => (typeof v === 'number'
    ? `<Cell ss:StyleID="n"><Data ss:Type="Number">${Number(v).toFixed(2)}</Data></Cell>`
    : `<Cell><Data ss:Type="String">${esc(v)}</Data></Cell>`);
  const rows = lines.map((l) => [
    l.employeeCode, l.employeeName, l.departmentName ?? '', l.designationName ?? '', PAY_TYPE_LABELS[l.payType] ?? l.payType,
    l.baseRate, l.paidDays, l.units, l.basicPay, l.allowancesTotal, l.overtimeHours, l.overtimeAmount, l.otherEarnings,
    l.grossPay, l.advanceDeductions, l.otherDeductions, l.totalDeductions, l.netPay, l.bankName ?? '', l.bankAccountNo ?? '',
  ]);
  const t = run.totals;
  const totalRow = ['Total', '', '', '', '', '', '', '', t.basic, t.allowances, '', t.overtime, t.otherEarnings, t.gross,
    t.advanceDeductions, t.otherDeductions, round2(t.advanceDeductions + t.otherDeductions), t.net, '', ''];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="h"><Font ss:Bold="1"/></Style>
  <Style ss:ID="n"><NumberFormat ss:Format="#,##0.00"/></Style>
 </Styles>
 <Worksheet ss:Name="Payroll ${esc(run.period)}">
  <Table>
   <Row><Cell ss:StyleID="h"><Data ss:Type="String">${esc(`Payroll Register — ${periodLabel(run)} — ${run.divisionName} — ${run.runNo} (${run.status})`)}</Data></Cell></Row>
   <Row><Cell><Data ss:Type="String">Generated ${pktTimestamp(new Date())}</Data></Cell></Row>
   <Row>${headers.map((h) => `<Cell ss:StyleID="h"><Data ss:Type="String">${esc(h)}</Data></Cell>`).join('')}</Row>
   ${rows.map((r) => `<Row>${r.map(cell).join('')}</Row>`).join('\n   ')}
   <Row>${totalRow.map(cell).join('')}</Row>
  </Table>
 </Worksheet>
</Workbook>`;
  const blob = new Blob([xml], { type: 'application/vnd.ms-excel' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `payroll-${run.period}-${run.divisionName.replace(/[^A-Za-z0-9]+/g, '-')}.xls`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function round2(n: number) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
