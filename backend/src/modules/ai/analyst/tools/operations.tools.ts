import { partLineTotalSql } from '../../../maintenance/services/job-card-cost.util';
import type { AnalystColumn, AnalystKpi, AnalystTable, AnalystTool, Row, Slots, ToolContext } from '../analyst.types';
import { addDays, day, num, plural, qty, round2, table } from '../analyst-format';
import { inventoryTools } from './inventory.tools';
import { procurementTools } from './procurement.tools';
import { productionTools } from './production.tools';
import { salesTools } from './sales.tools';
import { AccessDenied, departmentsOf, emptyResult, periodOf, periodText, scopeText, tool } from './tool-kit';

const JOB_CARD = 'maintenance.job_card.view';
const words = (value: unknown) => String(value ?? '').toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

const jobCards = tool({
  name: 'job_cards',
  permissions: [JOB_CARD],
  description: 'Maintenance job cards: open breakdowns, or all for dates or a machine, with hours stopped and parts cost. '
    + 'Use metric "cost" for maintenance or downtime cost.',
  async run(ctx) {
    const { slots } = ctx;
    const cost = slots.metric === 'cost' || slots.metric === 'value';
    const dated = Boolean(slots.from && slots.to);
    const status = slots.status ?? (dated || cost || slots.document ? 'all' : 'open');
    const openOnly = status === 'open' || status === 'overdue';
    const period = openOnly && !dated ? { from: null, to: null, label: 'Now' } : slots.document || (slots.machine && !dated && !cost) ? periodOf(ctx, 'all') : periodOf(ctx);
    const departments = await departmentsOf(ctx);
    const scope = scopeText(slots, departments);
    const rows = await ctx.query(`
      SELECT j.job_card_no, COALESCE(m.machine_code, m.machine_name, 'No machine') AS machine, dep.name AS department, j.current_status AS status, j.maintenance_type AS type, j.priority,
             LEFT(TRIM(COALESCE(j.complaint, j.description, '')), 140) AS complaint, (j.requested_at AT TIME ZONE 'Asia/Karachi')::date::text AS date,
             (GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(j.closed_at, j.approved_at, j.completed_at, NOW()) - j.requested_at))) / 3600)::float8 AS hours,
             COALESCE(NULLIF(j.confirmed_total_cost, 0), NULLIF(j.confirmed_parts_cost, 0),
               (SELECT SUM(${partLineTotalSql('p')}) FROM public.maintenance_job_card_parts p
                 WHERE p.job_card_id = j.id AND p.is_active AND p.deleted_at IS NULL AND p.reversed_at IS NULL), 0)::float8 AS cost
        FROM public.maintenance_job_cards j
        LEFT JOIN public.machines m ON m.id = j.machine_id
        LEFT JOIN public.departments dep ON dep.id = m.department_id
       WHERE j.company_id = $1 AND j.is_active AND j.deleted_at IS NULL AND j.current_status NOT IN ('CANCELLED', 'REJECTED')
         AND ($2::uuid[] IS NULL OR COALESCE(j.division_id, m.division_id) = ANY($2::uuid[]))
         AND ($3::date IS NULL OR (j.requested_at AT TIME ZONE 'Asia/Karachi')::date BETWEEN $3::date AND $4::date)
         AND ($5::text IS NULL OR REPLACE(UPPER(m.machine_code), ' ', '') = $5)
         AND ($6::uuid[] IS NULL OR m.department_id = ANY($6::uuid[]))
         AND ($7::text IS NULL OR j.job_card_no ILIKE '%' || REPLACE($7, '-', '%') || '%')
         AND (NOT $8::boolean OR j.current_status NOT IN ('CLOSED', 'APPROVED', 'COMPLETED'))
         AND ($9::text <> 'closed' OR j.current_status IN ('CLOSED', 'APPROVED', 'COMPLETED'))
       ORDER BY j.requested_at DESC`,
      [ctx.companyId, await ctx.divisions(JOB_CARD), period.from, period.to, slots.machine ?? null, departments?.map((d) => d.id) ?? null, slots.document ?? null, openOnly, status]);
    const title = cost ? 'Maintenance cost' : openOnly ? 'Open job cards' : 'Job cards';
    if (!rows.length) return emptyResult(title, scope, period.label, `There are no ${openOnly ? 'open ' : ''}job cards for **${scope}**${period.from ? ` (${period.label})` : ''}.`, ['Top downtime reasons this month', 'Job cards last month']);
    if (cost && ctx.financials) rows.sort((a, b) => num(b.cost) - num(a.cost));
    const breakdowns = rows.filter((r) => r.type === 'BREAKDOWN');
    const hours = rows.reduce((s, r) => s + num(r.hours), 0);
    const total = rows.reduce((s, r) => s + num(r.cost), 0);
    const byMachine = [...new Set(rows.map((r) => r.machine))].map((name) => ({ name, hours: rows.filter((r) => r.machine === name).reduce((s, r) => s + num(r.hours), 0) })).sort((a, b) => b.hours - a.hours);
    const money = ctx.financials;
    return {
      title, scope, period: period.label,
      summary: cost && money
        ? total > 0 ? `**${qty(total, 'PKR')} was spent on parts** for ${plural(rows.length, 'job card')}. ${rows[0].machine} cost the most, ${qty(rows[0].cost, 'PKR')} on ${rows[0].job_card_no}.`
          : `**No parts cost is recorded** on the ${plural(rows.length, 'job card')} of this period. ${byMachine[0].name} was down the longest, ${qty(byMachine[0].hours, 'h')}.`
        : `**${plural(rows.length, openOnly ? 'job card is open' : 'job card', openOnly ? 'job cards are open' : 'job cards')}**${breakdowns.length ? `, ${plural(breakdowns.length, 'breakdown')} among them` : ''}. ${byMachine[0].name} has been down the longest, ${qty(byMachine[0].hours, 'h')}.`,
      kpis: [
        { label: openOnly ? 'Open job cards' : 'Job cards', value: String(rows.length), tone: openOnly ? 'warn' : undefined },
        { label: 'Breakdowns', value: String(breakdowns.length), tone: breakdowns.length ? 'bad' : 'good' },
        { label: 'Hours from report to repair', value: qty(hours, 'h') },
        ...(money ? [{ label: 'Parts cost', value: qty(total, 'PKR') }] : []),
      ],
      tables: [table({
        title,
        columns: [{ key: 'card', label: 'Job card' }, { key: 'machine', label: 'Machine' }, { key: 'department', label: 'Department' }, { key: 'type', label: 'Type' }, { key: 'priority', label: 'Priority' }, { key: 'date', label: 'Reported', kind: 'date' },
          { key: 'hours', label: openOnly ? 'Open for h' : 'Hours', kind: 'number' }, ...(money ? [{ key: 'cost', label: 'Parts cost PKR', kind: 'number' } as AnalystColumn] : []), { key: 'status', label: 'Status' }, { key: 'complaint', label: 'Complaint' }],
        rows: rows.map((r) => ({ card: r.job_card_no, machine: r.machine, department: r.department, type: words(r.type), priority: words(r.priority), date: day(r.date), hours: round2(r.hours), cost: round2(r.cost), status: words(r.status), complaint: r.complaint || null })),
        totals: rows.length > 1 ? [{ card: 'Total', hours: round2(hours), cost: round2(total) }] : undefined,
      }, slots.limit)],
      notes: [
        ...(money ? ['Cost is the parts used. Technicians are salaried, so labour is not added.'] : cost ? ['Costs are hidden because your account does not have financial access.'] : []),
        'Hours are clock hours from the report until the card was closed, not production hours lost.',
      ],
      followUps: ['Top downtime reasons this month', cost ? 'Open breakdown job cards' : 'Maintenance cost this month', 'Job cards last month'],
    };
  },
});

const HR = ['hr.dashboard.view', 'hr.employee.view', 'hr.attendance.view'];
const hrSummary = tool({
  name: 'hr_summary',
  permissions: HR,
  description: 'Head count by department, attendance on a day and leave requests. Individual pay is never returned.',
  async run(ctx) {
    const { slots } = ctx;
    const held = (await Promise.all(HR.map(async (code) => ((await ctx.can(code)) ? code : null)))).filter(Boolean) as string[];
    const divisions = await ctx.divisions(held[0]);
    const departments = await departmentsOf(ctx);
    const scope = scopeText(slots, departments);
    const date = slots.to ?? ctx.today;
    const mayCount = held.includes(HR[0]) || held.includes(HR[1]);
    const mayAttend = held.includes(HR[0]) || held.includes(HR[2]);
    // Pay is a company secret even in total for a department of one, so only the company-wide figure is ever shown.
    const mayPay = ctx.financials && (await ctx.can('hr.payroll.view')) && !divisions && !departments && !slots.division;
    const params = [ctx.companyId, divisions, departments?.map((d) => d.id) ?? null];
    const where = `e.company_id = $1 AND e.is_active AND e.status = 'ACTIVE' AND ($2::uuid[] IS NULL OR d.division_id = ANY($2::uuid[])) AND ($3::uuid[] IS NULL OR e.department_id = ANY($3::uuid[]))`;
    const staff = await ctx.query(`
      SELECT COALESCE(d.name, 'No department') AS department, COUNT(*)::int AS people, COUNT(*) FILTER (WHERE e.monthly_salary > 0)::int AS paid, COALESCE(SUM(e.monthly_salary), 0)::float8 AS pay
        FROM public.hr_employees e LEFT JOIN public.departments d ON d.id = e.department_id WHERE ${where} GROUP BY 1 ORDER BY 2 DESC, 1`, params);
    const attendance = mayAttend ? await ctx.query(`
      SELECT COALESCE(d.name, 'No department') AS department, UPPER(a.status) AS status, COUNT(*)::int AS people
        FROM public.hr_attendance a JOIN public.hr_employees e ON e.id = a.employee_id LEFT JOIN public.departments d ON d.id = e.department_id
       WHERE ${where} AND a.attendance_date = $4::date GROUP BY 1, 2`, [...params, date]) : [];
    const leave = mayAttend ? await ctx.query(`
      SELECT COUNT(*) FILTER (WHERE UPPER(l.status) IN ('PENDING', 'SUBMITTED'))::int AS waiting,
             COUNT(*) FILTER (WHERE UPPER(l.status) = 'APPROVED' AND $4::date BETWEEN l.start_date AND l.end_date)::int AS away
        FROM public.hr_leave_requests l JOIN public.hr_employees e ON e.id = l.employee_id LEFT JOIN public.departments d ON d.id = e.department_id WHERE ${where}`, [...params, date]) : [{ waiting: 0, away: 0 }];
    const people = staff.reduce((s, r) => s + r.people, 0);
    if (!people) return emptyResult('People', scope, 'Now', `No active employee is recorded for **${scope}**.`, ['Employees by department']);
    const marked = attendance.reduce((s, r) => s + r.people, 0);
    const present = attendance.filter((r) => ['PRESENT', 'LATE', 'HALF_DAY'].includes(r.status)).reduce((s, r) => s + r.people, 0);
    const paid = staff.reduce((s, r) => s + r.paid, 0);
    return {
      title: 'People and attendance', scope, period: day(date),
      summary: `${mayCount ? `**${plural(people, 'active employee')}** in ${plural(staff.length, 'department')}. ` : ''}`
        + (!mayAttend ? '' : marked ? `**${present} of ${marked} marked were present** on ${day(date)}.` : `No attendance is recorded for ${day(date)}.`),
      kpis: [
        ...(mayCount ? [{ label: 'Active employees', value: String(people) }] : []),
        ...(mayAttend ? [{ label: 'Present', value: marked ? String(present) : 'Not recorded', hint: marked ? `${marked} marked` : undefined }, { label: 'Leave to approve', value: String(leave[0].waiting), hint: `${leave[0].away} on leave` }] : []),
        ...(mayPay ? [{ label: 'Monthly pay', value: paid ? qty(staff.reduce((s, r) => s + num(r.pay), 0), 'PKR') : 'Not recorded', hint: paid ? `${paid} of ${people} have a salary set` : undefined }] : []),
      ],
      tables: mayCount ? [table({
        title: 'Employees by department',
        columns: [{ key: 'department', label: 'Department' }, { key: 'people', label: 'Employees', kind: 'number' }, ...(marked ? [{ key: 'present', label: 'Present', kind: 'number' } as AnalystColumn] : [])],
        rows: staff.map((r) => ({ department: r.department, people: r.people, present: attendance.filter((a) => a.department === r.department && ['PRESENT', 'LATE', 'HALF_DAY'].includes(a.status)).reduce((s, a) => s + a.people, 0) })),
        totals: [{ department: 'Total', people, ...(marked ? { present } : {}) }],
      })] : [],
      notes: ['Individual salaries are never shown in chat.'],
      followUps: ['Overtime Man-Hours this month', 'Production by operator', 'Business overview'],
    };
  },
});

const financeSummary = tool({
  name: 'finance_summary',
  permissions: ['finance.report.pl'],
  financialOnly: true,
  description: 'Posted revenue, direct cost, expenses and profit for any dates, and the cash, receivable and payable balances at the end of them.',
  async run(ctx) {
    const period = periodOf(ctx);
    const divisions = await ctx.divisions('finance.report.pl');
    const scope = scopeText({ division: ctx.slots.division });
    const rows = await ctx.query(`
      SELECT a.account_code AS code, a.account_name AS name, a.account_type AS type, a.is_ar, a.is_ap, a.is_bank_cash,
             COALESCE(SUM(l.debit - l.credit) FILTER (WHERE j.entry_date >= $2::date), 0)::float8 AS moved, COALESCE(SUM(l.debit - l.credit), 0)::float8 AS balance
        FROM public.finance_journal_lines l JOIN public.finance_journals j ON j.id = l.journal_id JOIN public.finance_accounts a ON a.id = l.account_id
       WHERE j.company_id = $1 AND j.status = 'POSTED' AND j.entry_date <= $3::date AND ($4::uuid[] IS NULL OR COALESCE(l.division_id, j.division_id) = ANY($4::uuid[]))
       GROUP BY a.id ORDER BY a.account_code`, [ctx.companyId, period.from, period.to, divisions]);
    // The same sections as the profit and loss report.
    const code = (r: any) => parseInt(String(r.code).replace(/\D/g, ''), 10) || 0;
    const pl = rows.filter((r) => ['REVENUE', 'EXPENSE'].includes(r.type) && Math.abs(num(r.moved)) > 0.004)
      .map((r) => ({ ...r, amount: r.type === 'REVENUE' ? -num(r.moved) : num(r.moved), section: r.type === 'REVENUE' ? (code(r) >= 4200 ? 'Other income' : 'Revenue') : code(r) >= 5000 && code(r) <= 5299 ? 'Direct cost' : 'Operating expense' }));
    if (!pl.length) return emptyResult('Finance summary', scope, period.label, `No revenue or expense is posted for **${scope}** (${period.label}).`, ['Finance summary last month', 'Outstanding customer balances']);
    const sum = (section: string) => pl.filter((r) => r.section === section).reduce((s, r) => s + r.amount, 0);
    const [revenue, direct, expense, other] = ['Revenue', 'Direct cost', 'Operating expense', 'Other income'].map(sum);
    const gross = revenue - direct;
    // Store consumption alone is not the cost of what was sold.
    const unposted = revenue > 0 && !pl.some((r) => code(r) >= 5000 && code(r) < 5200);
    const net = gross - expense + other;
    const held = (flag: string, sign = 1) => round2(rows.filter((r) => r[flag]).reduce((s, r) => s + sign * num(r.balance), 0));
    const list: Row[] = pl.map((r) => ({ section: r.section, account: `${r.code} ${r.name}`, amount: round2(r.amount) }));
    return {
      title: 'Finance summary', scope, period: period.label,
      summary: `${unposted ? '**No cost of goods sold is posted for these dates, so this profit is overstated.**\n' : ''}**Revenue ${qty(revenue, 'PKR')}, net ${net < 0 ? 'loss' : 'profit'} ${qty(Math.abs(net), 'PKR')}.** Direct cost was ${qty(direct, 'PKR')} and operating expenses ${qty(expense, 'PKR')}.`,
      kpis: [
        { label: 'Revenue', value: qty(revenue, 'PKR') }, { label: 'Gross profit', value: qty(gross, 'PKR'), hint: unposted ? 'Before cost of goods sold' : revenue > 0 ? `${round2((gross / revenue) * 100)}% of revenue` : undefined, tone: gross < 0 ? 'bad' : unposted ? 'warn' : 'good' },
        { label: net < 0 ? 'Net loss' : 'Net profit', value: qty(Math.abs(net), 'PKR'), hint: unposted ? 'Overstated' : undefined, tone: net < 0 ? 'bad' : unposted ? 'warn' : 'good' }, { label: 'Cash and bank', value: qty(held('is_bank_cash'), 'PKR'), hint: `on ${day(period.to)}` },
      ],
      tables: [
        table({ title: 'Profit and loss', columns: [{ key: 'section', label: 'Section' }, { key: 'account', label: 'Account' }, { key: 'amount', label: 'Amount PKR', kind: 'number' }], rows: list, totals: [{ section: net < 0 ? 'Net loss' : 'Net profit', amount: round2(net) }] }),
        table({
          title: `Balances on ${day(period.to)}`, columns: [{ key: 'name', label: 'Balance' }, { key: 'amount', label: 'Amount PKR', kind: 'number' }],
          rows: [{ name: 'Cash and bank', amount: held('is_bank_cash') }, { name: 'Receivable from customers', amount: held('is_ar') }, { name: 'Payable to suppliers', amount: held('is_ap', -1) }],
        }),
      ],
      notes: ['From posted journals only.', ...(period.explicit ? [] : ['No dates were given, so this covers the current month to date.'])],
      followUps: ['Finance summary last month', 'Outstanding customer balances', 'What do we owe suppliers?'],
    };
  },
});

const parts = [...productionTools, ...inventoryTools, ...salesTools, ...procurementTools, jobCards];
const part = (name: string): AnalystTool => parts.find((t) => t.name === name)!;

async function allowed(ctx: ToolContext, t: AnalystTool): Promise<boolean> {
  if (t.financialOnly && !ctx.financials) return false;
  for (const code of t.permissions) if (await ctx.can(code)) return true;
  return false;
}

const DENIED = Symbol('denied');
/** A section the caller has no division for is left out; the other sections still answer. */
async function unlessDenied<T>(read: () => Promise<T>): Promise<T | typeof DENIED> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof AccessDenied) return DENIED;
    throw error;
  }
}

const businessOverview = tool({
  name: 'business_overview',
  permissions: ['ai.query'],
  description: 'A short picture of the whole business: latest production, open and overdue sales and purchase orders, open job cards and import reorder alerts.',
  async run(ctx) {
    const { slots, today } = ctx;
    const dated = Boolean(slots.from && slots.to);
    let dates: Pick<Slots, 'from' | 'to' | 'periodLabel'> = { from: slots.from, to: slots.to, periodLabel: slots.periodLabel };
    if (!dated && (await allowed(ctx, part('production_summary')))) {
      // Yesterday is often not entered yet, so the overview shows the last day that is.
      const divisions = await unlessDenied(() => ctx.divisions(part('production_summary').permissions[0]));
      const [row] = divisions === DENIED ? [] : await ctx.query<{ latest: string | null }>(
        `SELECT MAX(pe.entry_date)::text AS latest FROM public.production_entries pe JOIN public.departments dep ON dep.id = pe.department_id
          WHERE pe.company_id = $1 AND pe.is_active AND pe.deleted_at IS NULL AND pe.entry_date <= $2::date
            AND ($3::uuid[] IS NULL OR COALESCE(pe.division_id, dep.division_id) = ANY($3::uuid[]))`, [ctx.companyId, today, divisions]);
      const latest = row?.latest ?? addDays(today, -1);
      dates = { from: latest, to: latest, periodLabel: 'Latest recorded day' };
    }
    const base: Slots = { division: slots.division };
    const sections: Array<[string, string, Slots]> = [
      ['Production', 'production_summary', { ...base, ...dates, groupBy: 'department' }], ['Sales orders', 'sales_orders', { ...base, status: 'open' }],
      ['Purchasing', 'purchase_orders', { ...base, status: 'open' }], ['Maintenance', 'job_cards', { ...base, status: 'open' }], ['Imports', 'import_reorder', base],
    ];
    const lines: string[] = [];
    const kpis: AnalystKpi[] = [];
    const tables: AnalystTable[] = [];
    const hidden: string[] = [];
    for (const [label, name, s] of sections) {
      const t = part(name);
      if (!(await allowed(ctx, t))) {
        hidden.push(label.toLowerCase());
        continue;
      }
      const result = await unlessDenied(() => t.run({ ...ctx, slots: s }));
      if (result === DENIED) {
        hidden.push(label.toLowerCase());
        continue;
      }
      const sentences = result.summary.split('\n').map((line) => line.replace(/^- /, '').replace(/\*\*/g, '')).join(' ');
      if (name === 'production_summary' && !result.empty) {
        lines.push(`- **${label}:** ${plural(result.tables[0].rows.length, 'stage')} reported. ${result.kpis.filter((k) => / output$/.test(k.label)).map((k) => `${k.label.replace(/ output$/, '')} ${k.value}`).join(', ') || sentences} on ${dates.from === dates.to ? day(dates.from) : periodText(dates.from!, dates.to!)}.`);
        kpis.push(...result.kpis.filter((k) => / output$/.test(k.label)).slice(0, 2));
        tables.push(...result.tables);
      } else lines.push(`- **${label}:** ${sentences}`);
      if (name === 'sales_orders' || name === 'purchase_orders') {
        const late = result.kpis.find((k) => k.label === 'Overdue');
        if (late) kpis.push({ ...late, label: name === 'sales_orders' ? 'Overdue SOCs' : 'Overdue POs' });
      }
    }
    if (!lines.length) return emptyResult('Business overview', scopeText(base), 'Now', 'Your account cannot view production, sales, purchasing or maintenance data, so there is nothing to summarise.');
    return {
      title: 'Business overview', scope: scopeText(base), period: dated ? periodText(slots.from!, slots.to!, slots.periodLabel) : day(today), summary: lines.join('\n'), kpis: kpis.slice(0, 4), tables,
      notes: hidden.length ? [`Not shown because your account has no access: ${hidden.join(', ')}.`] : [],
      followUps: ['Overdue purchase orders', 'Overdue sales orders', 'Top downtime reasons this week'],
    };
  },
});

export const ANALYST_TOOLS: AnalystTool[] = [...parts, hrSummary, financeSummary, businessOverview];
