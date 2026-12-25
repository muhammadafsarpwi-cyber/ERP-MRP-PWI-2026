import { Injectable, Logger } from '@nestjs/common';
import { ActivityLogService } from '../../audit/services/activity-log.service';
import { resolveEntities } from './analyst-entities';
import { nowPkt, qty, round2, todayPkt } from './analyst-format';
import { continuePlan, PlanState, readQuestion, Reading, slotsFor, TOOL_SLOTS } from './analyst-intent';
import { AnalystLlmService } from './analyst-llm.service';
import { AnalystCaller, AnalystToolsService } from './analyst-tools.service';
import type { AnalystReply, ChatTurn, Slots, ToolName, ToolResult } from './analyst.types';

/** Division, department and dates picked on the page. A question that names its own always wins. */
export type PageScope = Pick<Slots, 'division' | 'departments' | 'from' | 'to'> & {
  /** The message from which the picked division and department replace the place carried over from earlier questions. */
  placeFrom?: number;
  /** The same for the dates. */
  datesFrom?: number;
};
export interface RequestInfo { email: string | null; ip?: string; userAgent?: string }
type Run = { name: ToolName; result: ToolResult; /** What sets this run apart from the others: a period or a machine. */ label?: string };

const STARTERS = ['Business overview', 'Production by department yesterday', 'Overdue purchase orders', 'Top downtime reasons this week'];
const CAPABILITIES = `I answer from live ERP data and remember what we were talking about. You can ask about:
- **Production:** output, targets, rejection, downtime and overtime, by department, machine, item or date
- **Stock:** balances, low and dead stock, movements, PE Liner and Nipple reorder needs
- **Sales:** open and overdue SOCs, dispatches, dispatch readiness, top customers and balances
- **Purchasing:** open and overdue POs, requisitions, RFQs and suppliers
- **Operations:** maintenance job cards, people and financial summaries

I can only read. I never change anything in the ERP.`;

@Injectable()
export class AnalystService {
  private readonly logger = new Logger(AnalystService.name);

  constructor(private readonly tools: AnalystToolsService, private readonly llm: AnalystLlmService, private readonly activityLog: ActivityLogService) {}

  async chat(messages: ChatTurn[], scope: PageScope, caller: AnalystCaller, info: RequestInfo): Promise<AnalystReply> {
    const question = messages[messages.length - 1].content;
    const reading = readQuestion(question, todayPkt());
    let reply: AnalystReply | null = null;
    if (reading.kind === 'greeting' || reading.kind === 'help') reply = this.say(reading.kind === 'greeting' ? 'Hello' : 'What I can do', reading.kind === 'greeting' ? `Hello. ${CAPABILITIES}` : CAPABILITIES, STARTERS);
    else if (reading.kind === 'thanks') reply = this.say('You are welcome', 'You are welcome. Ask me anything else about the business.', STARTERS.slice(0, 3));
    else {
      // Whatever goes wrong with the cloud model, the built-in engine still answers.
      reply = await this.fromModel(messages, reading, scope, caller).catch((error: Error) => {
        this.logger.error(`The cloud model step failed: ${error.message}. The local engine answers instead.`);
        return null;
      });
      if (!reply && reading.kind === 'write') {
        reply = this.say('Read only', 'I can only read the ERP, so I cannot create, change, approve or delete records. Please use the page for that document. I can show you its current status here.', ['Open purchase orders', 'Pending purchase requisitions', 'Open sales orders']);
      }
      reply ??= await this.fromLocalEngine(messages, scope, caller).catch((error: Error) => {
        this.logger.error(`The local engine failed: ${error.message}`, error.stack);
        return this.say('No answer', 'This question could not be answered, so there is no figure to show. Name the department, item or document and the dates, then ask again.', STARTERS.slice(0, 3));
      });
    }
    await this.audit(question, reply, caller, info);
    return reply;
  }

  private async fromModel(messages: ChatTurn[], reading: Reading, scope: PageScope, caller: AnalystCaller): Promise<AnalystReply | null> {
    const turns = messages.slice(-12).map((m) => ({ role: m.role, content: m.content.slice(0, 2500) }));
    while (turns[0]?.role === 'assistant') turns.shift();
    const picked = [scope.division && `division ${scope.division}`, scope.departments?.length && `departments ${scope.departments.join(', ')}`, scope.from && scope.to && `dates ${scope.from} to ${scope.to}`].filter(Boolean);
    if (picked.length) turns[turns.length - 1].content += `\n\n(Page filters${scope.placeFrom || scope.datesFrom ? ', changed during this conversation' : ''}, use them unless the question names its own: ${picked.join('; ')})`;
    const outcome = await this.llm.answer(turns, await this.tools.available(caller), caller.companyId, (name, slots) => this.tools.run(name, slots, caller));
    if (!outcome) return null;
    // Figures must come from the ERP: a data question answered without a lookup goes to the local engine.
    if (!outcome.results.length && reading.kind === 'data' && (reading.tools.length || /\d/.test(outcome.text))) return null;
    const shown = outcome.results.filter((r) => !r.result.failed && !r.result.empty).slice(-3);
    return { ...this.compose(shown), engine: 'llm', model: outcome.model, answer: outcome.text, ...(shown.length ? {} : { title: 'Answer', suggestions: STARTERS.slice(0, 3) }) };
  }

  private async fromLocalEngine(messages: ChatTurn[], scope: PageScope, caller: AnalystCaller): Promise<AnalystReply> {
    const today = todayPkt();
    const catalog = await this.tools.catalog(caller.companyId).catch(() => {
      this.logger.warn('Customer and item names could not be loaded, so they are not recognised in this question.');
      return { customer: [], supplier: [], item: [], warehouse: [], machines: [] };
    });
    // The conversation is read again from its first question, so nothing has to be stored between requests.
    let plan: PlanState | null = null;
    let unmatched: string[] = [];
    let asked: Slots = {};
    let machines: string[] = [];
    let unused: string[] = [];
    for (const [index, turn] of messages.entries()) {
      const earlier = plan as PlanState | null;
      if (earlier && (index === scope.placeFrom || index === scope.datesFrom)) plan = { tools: earlier.tools, slots: applyFilters(earlier.slots, scope, index) };
      if (turn.role !== 'user') continue;
      const reading = readQuestion(turn.content, today);
      if (reading.kind !== 'data') continue;
      const found = resolveEntities(reading, turn.content, catalog, plan?.tools[0]);
      reading.slots = { ...reading.slots, ...found.slots };
      if (found.tool && !reading.tools.length) reading.tools = [found.tool];
      else if (found.tool && reading.weak) { reading.tools = [found.tool]; reading.weak = false; }
      plan = continuePlan(plan, reading);
      unmatched = found.unmatched;
      asked = reading.slots;
      unused = reading.ignored;
      machines = found.machines;
    }
    const understood = Boolean(plan?.tools.length);
    const state: PlanState = understood ? plan! : { tools: ['business_overview'], slots: plan?.slots ?? {} };
    if (unmatched.length && !state.slots.item && ['stock_levels', 'stock_movements'].includes(state.tools[0])) {
      state.slots = { ...state.slots, item: unmatched.join(' ') };
      unmatched = [];
    }
    if (!state.slots.division && !state.slots.departments && !state.slots.machine) state.slots = { ...pickScope(scope), ...state.slots };
    if (!state.slots.from && scope.from && scope.to) state.slots = { ...state.slots, from: scope.from, to: scope.to };

    const runs: Run[] = [];
    for (const name of state.tools.slice(0, 3)) {
      const versions: Array<{ slots: Slots; label?: string }> = state.compare && TOOL_SLOTS[name].includes('from')
        ? state.compare.map((p) => ({ slots: { from: p.from, to: p.to, periodLabel: p.label } }))
        : machines.length > 1 && TOOL_SLOTS[name].includes('machine') ? machines.map((machine) => ({ slots: { machine }, label: machine })) : [{ slots: {} }];
      for (const v of versions) {
        if (runs.length < 4) runs.push({ name, label: v.label, result: await this.tools.run(name, slotsFor(name, { ...state.slots, ...v.slots }), caller) });
      }
    }
    const reply = this.compose(runs);
    const ignored = (['customer', 'supplier', 'item', 'warehouse', 'machine', 'departments'] as Array<keyof Slots>)
      .filter((k) => asked[k] !== undefined && !state.tools.some((t) => TOOL_SLOTS[t].includes(k))).map((k) => String(k).replace(/s$/, ''));
    if (ignored.length) reply.notes.unshift(`This answer is not narrowed by ${ignored.join(' or ')}, because these records are not kept that way.`);
    if (unused.length) {
      // "No dates were given" would be wrong here: one was given, but it could not be read.
      reply.notes = reply.notes.filter((n) => !n.startsWith('No dates were given'));
      reply.notes.unshift(`“${unused.slice(0, 3).join('”, “')}” could not be applied${reply.period && reply.period !== 'Now' ? `. This answer covers ${reply.period}` : ', so nothing was left out for it'}.`);
    }
    if (!understood) reply.answer = `I could not tell which records you need, so here is the business as it stands. Name a department, item, customer or document to go deeper.\n${reply.answer}`;
    else if (unmatched.length) reply.notes.unshift(`“${unmatched.slice(0, 5).join(' ')}” does not match a customer, supplier, item or machine, so it was not used as a filter.`);
    const last = messages[messages.length - 1].content.trim().toLowerCase();
    reply.suggestions = reply.suggestions.filter((s) => s.toLowerCase() !== last);
    return reply;
  }

  /** One result as it is, or several under their own headings. */
  private compose(runs: Run[]): AnalystReply {
    const results = runs.map((r) => r.result);
    const several = results.length > 1;
    const unique = (list: string[]) => [...new Set(list.filter(Boolean))];
    const labels = new Map(runs.map((r) => [r.result, r.label]));
    const short = (r: ToolResult) => labels.get(r) ?? r.period.split(',')[0];
    const inline = (r: ToolResult) => short(r).replace(/^[A-Z](?=[a-z]+ [a-z])/, (c) => c.toLowerCase());
    const sameTool = several && new Set(runs.map((r) => r.name)).size === 1;
    return {
      engine: 'local',
      title: unique(results.map((r) => r.title)).join(' and '),
      answer: several ? results.map((r) => `**${sameTool ? labels.get(r) ?? r.period : r.title}**\n${r.summary}`).join('\n\n') + (sameTool ? difference(results[0], results[1], inline) : '') : results[0]?.summary ?? '',
      kpis: several ? results.flatMap((r) => r.kpis.slice(0, 2).map((k) => (sameTool ? { ...k, hint: short(r) } : k))).slice(0, 4) : results[0]?.kpis.slice(0, 4) ?? [],
      tables: results.flatMap((r) => (several ? r.tables.map((t) => ({ ...t, title: sameTool ? `${t.title}, ${inline(r)}` : t.title })) : r.tables)).slice(0, 5),
      notes: unique(results.flatMap((r) => r.notes)),
      suggestions: unique(several ? results.flatMap((r) => r.followUps.slice(0, 2)) : results[0]?.followUps ?? []).slice(0, 4),
      scope: unique(results.map((r) => r.scope)).join('; '), period: unique(results.map((r) => r.period)).join('; '),
      tools: unique(runs.map((r) => r.name)) as ToolName[], asOf: nowPkt(),
    };
  }

  private say(title: string, answer: string, suggestions: string[]): AnalystReply {
    return { engine: 'local', title, answer, kpis: [], tables: [], notes: [], suggestions, scope: '', period: '', tools: [], asOf: nowPkt() };
  }

  /** The question and the lookups it used, never the figures that came back. */
  private async audit(question: string, reply: AnalystReply, caller: AnalystCaller, info: RequestInfo): Promise<void> {
    const entry = await this.activityLog.log({
      actorUserId: caller.erpUserId ?? undefined, actorEmail: info.email ?? undefined, action: 'AI_ANALYST_QUERY', targetType: 'ai_assistant', targetName: reply.engine,
      details: JSON.stringify({ question: question.slice(0, 500), companyId: caller.companyId, tools: reply.tools, engine: reply.engine, model: reply.model ?? null, financialMasked: !caller.canViewFinancials }).slice(0, 4000),
      ipAddress: info.ip, userAgent: info.userAgent,
    }).catch(() => null);
    if (!entry) this.logger.error('AI audit log was NOT written for an analyst question.');
  }
}

function difference(a: ToolResult, b: ToolResult, name: (r: ToolResult) => string): string {
  if (!a.headline || !b.headline || a.headline.unit !== b.headline.unit || !(b.headline.value > 0)) return '';
  const gap = a.headline.value - b.headline.value;
  return `\n\n${a.headline.what} for ${name(a)} is **${round2(Math.abs(gap / b.headline.value) * 100)}% ${gap < 0 ? 'lower' : 'higher'}** than ${name(b)}, a difference of ${qty(Math.abs(gap), a.headline.unit)}.`;
}
/** The user changed the filters in the middle of a conversation: the subject stays, the place and dates follow the filters. */
function applyFilters(slots: Slots, scope: PageScope, index: number): Slots {
  let next = { ...slots };
  if (index === scope.placeFrom) {
    for (const k of ['division', 'departments', 'machine'] as const) delete next[k];
    next = { ...next, ...pickScope(scope) };
  }
  if (index === scope.datesFrom && scope.from && scope.to) {
    delete next.periodLabel;
    next = { ...next, from: scope.from, to: scope.to };
  }
  return next;
}
const pickScope = (scope: PageScope): Slots => ({ ...(scope.division ? { division: scope.division } : {}), ...(scope.departments?.length ? { departments: scope.departments } : {}) });
