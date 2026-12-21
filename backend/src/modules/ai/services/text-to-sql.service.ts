import { BadRequestException, HttpException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { aiConfig } from '../../../config/ai.config';
import { ActivityLogService } from '../../audit/services/activity-log.service';
import {
  AiAnswer,
  AiChartMetadata,
  AiChartSeries,
  GeminiSqlResponse,
  SchemaCatalog,
} from '../interfaces/ai-assistant.interface';
import { ReadOnlyDataSourceService } from './read-only-datasource.service';
import { EmptyResultAdvisorService } from './empty-result-advisor.service';
import { UniversalLlmService } from './universal-llm.service';
import { SchemaCatalogService } from './schema-catalog.service';
import { SqlGuardService } from './sql-guard.service';
import { AiCallerAccess } from './ai-access.service';
import { AiResponseMode, buildConciseAnswer, resolveResponseMode } from '../utils/answer-mode.util';
import { departmentKey, DivisionKey, matchDepartments } from '../utils/department-match.util';

const DIVISION_CODE_RE: Record<DivisionKey, RegExp> = {
  CCD: /CCD/i,
  SPI: /SPI|SPD/i,
  WRD: /WRD/i,
  OCD: /OCD/i,
};

/** Urdu / Arabic script detection (for the dedicated Urdu explanation block). */
const URDU_SCRIPT_RE = /[\u0600-\u06FF]/;

export interface AskInput {
  question: string;
  /** `undefined` = unrestricted; `[]` = deny-all; otherwise allowed division UUIDs. */
  allowedDivisionIds: string[] | undefined;
  /**
   * Divisions the caller may use before the UI selection narrowed them. Lets a department
   * named in the question move to its own division without exceeding permissions.
   */
  permittedDivisionIds?: string[];
  /** Optional UI-selected department UUID / name to narrow queries further. */
  departmentId?: string;
  departmentName?: string;
  /** Departments every operational query must be limited to (set by `ask` from the question or the UI). */
  lockedDepartments?: Array<{ id: string; name: string }>;
  /** Optional UI-selected date window (YYYY-MM-DD). */
  dateFrom?: string;
  dateTo?: string;
  periodLabel?: string;
  /** Preferred response language ('en' default; 'ur' if user requested Urdu/Roman Urdu). */
  language?: 'en' | 'ur';
  /** Explicit answer length (Show Full Details); otherwise the question's wording decides. */
  detailLevel?: AiResponseMode;
  mode: 'text' | 'voice';
  /**
   * Caller identity, company and AI permissions (AiAccessService). Required in
   * production; optional only so isolated unit tests can omit it.
   */
  access?: AiCallerAccess;
  /** Division the user picked in the UI ('ALL' or a UUID) — recorded in the audit log. */
  uiDivisionId?: string;
  userId?: string;
  userEmail?: string;
  ipAddress?: string;
  userAgent?: string;
  transcript?: string;
  detectedLanguage?: string;
}

/**
 * "top customers", "top dispatch customer", "Top five customers to dispatch",
 * "top 5 sales customers", "best / biggest customers", "customer ranking".
 * Such rankings must use actually dispatched volume (or dispatched value).
 */
export const TOP_CUSTOMER_RANKING_RE =
  /\b(top|best|biggest|largest|leading|highest)\b(\s+(\d+|three|five|ten|dispatch(ed)?|sales|selling|sold))*\s+(customers?|clients?)\b|\b(customers?|clients?)\s+rank(ing|ings)?\b|(ٹاپ|بہترین|سب سے بڑ[اےی])\s+(\S+\s+){0,2}(کسٹمر|گاہک|خریدار)/i;

/**
 * TEXT-TO-SQL ORCHESTRATOR
 *
 * Pipeline (every step is defensive):
 *
 *   question ─► Gemini (schema-aware, JSON mode) ─► candidate SELECT
 *              ─► SqlGuard (SELECT-only + division row-scope + LIMIT)
 *                  ✗ rejected ─► feed reason back to Gemini (self-repair ↩)
 *              ─► read-only pg pool (BEGIN READ ONLY + statement_timeout)
 *                  ✗ DB error ─► feed error back to Gemini (self-repair ↩)
 *              ─► rows? ─► answer
 *                      └► zero rows? ─► EmptyResultAdvisor (probes +
 *                                       bilingual "did you mean" chips)
 *              ─► audit log (question + SQL + row count, never the data)
 *
 * The LLM is treated as an untrusted SQL *suggester*: it can never execute
 * anything by itself, and only ever sees the schema allow-list narrowed to
 * the caller's divisions. Maximum attempts = 1 + AI_MAX_REPAIR_ATTEMPTS.
 */
@Injectable()
export class TextToSqlService {
  private readonly logger = new Logger(TextToSqlService.name);
  private readonly cfg = aiConfig(this.config);

  constructor(
    private readonly config: ConfigService,
    private readonly llm: UniversalLlmService,
    private readonly catalogService: SchemaCatalogService,
    private readonly guard: SqlGuardService,
    private readonly db: ReadOnlyDataSourceService,
    private readonly advisor: EmptyResultAdvisorService,
    private readonly activityLog: ActivityLogService,
  ) { }

  async ask(input: AskInput): Promise<AiAnswer> {
    const question = (input.question ?? '').trim();
    if (question.length < 2) {
      throw new BadRequestException({
        success: false,
        error: { code: 'AI_EMPTY_QUESTION', message: 'Please ask a question (at least 2 characters).' },
      });
    }
    if (question.length > 2000) {
      throw new BadRequestException({
        success: false,
        error: { code: 'AI_QUESTION_TOO_LONG', message: 'Question is too long (max 2000 characters).' },
      });
    }

    const startedAt = Date.now();
    const access = input.access;
    const canViewSql = access?.canViewSql ?? false;
    const maskFinancial = access ? !access.canViewFinancials : false;
    const orgId = access?.companyId;

    try {
      await this.db.ensureReady();
    } catch (err) {
      // H7: only SQL-authorised users see connection/role internals.
      if (!canViewSql && err instanceof HttpException) {
        throw new ServiceUnavailableException({
          success: false,
          error: {
            code: 'AI_DB_UNAVAILABLE',
            message: 'The AI assistant is temporarily unavailable. Please try again later or contact your administrator.',
          },
        });
      }
      throw err;
    }

    const fullCatalog = await this.catalogService.getCatalog();
    // H2: financial tables/columns disappear from the prompt AND the allow-list.
    const catalog = this.catalogService.forAccess(fullCatalog, {
      canViewFinancials: !maskFinancial,
    });
    input = this.applyDepartmentScope(input, question, fullCatalog);
    const activeProvider = await this.llm.getActiveProviderInfo(orgId).catch(() => null);
    const activeModelLabel = activeProvider?.model || this.cfg.gemini.model;
    const guardCtx = {
      catalog,
      allowedDivisionIds: input.allowedDivisionIds,
      maxRows: this.cfg.query.maxRows,
      actor: { userId: access?.erpUserId ?? input.userId, email: access?.email ?? input.userEmail },
      companyId: orgId,
      maskFinancial,
    };
    const wantsUrdu = input.language === 'ur' || URDU_SCRIPT_RE.test(question);
    const responseMode = resolveResponseMode(question, input.detailLevel);

    let llmMs = 0;
    let lastIssue = '';
    let previousSql = '';

    for (let attempt = 1; attempt <= 1 + this.cfg.gemini.maxRepairAttempts; attempt++) {
      // ── 1. LLM ────────────────────────────────────────────────────────────
      const llmStarted = Date.now();
      let candidate: GeminiSqlResponse;
      try {
        candidate = await this.llm.generateJson<GeminiSqlResponse>(
          this.buildSystemPrompt(catalog, input.allowedDivisionIds, {
            departmentId: input.departmentId,
            departmentName: input.departmentName,
            lockedDepartments: input.lockedDepartments,
            dateFrom: input.dateFrom,
            dateTo: input.dateTo,
            periodLabel: input.periodLabel,
            language: wantsUrdu ? 'ur' : input.language,
            maskFinancial,
            responseMode,
          }),
          this.buildUserPrompt(question, previousSql, lastIssue),
          0,
          orgId,
        );
      } finally {
        llmMs += Date.now() - llmStarted;
      }

      // ── 1b. Polite clarification instead of guessing an unrelated table ───
      if (candidate?.needs_clarification && candidate?.clarification_question?.trim()) {
        const totalMs = Date.now() - startedAt;
        const clarificationText = candidate.clarification_question.trim();
        const options = Array.isArray(candidate.clarification_options)
          ? candidate.clarification_options.map((o) => String(o || '').trim()).filter(Boolean).slice(0, 4)
          : undefined;
        const answer: AiAnswer = {
          status: 'clarification',
          mode: input.mode,
          question,
          transcript: input.transcript,
          detectedLanguage: input.detectedLanguage,
          sql: '',
          assumption: candidate.assumption,
          explanation: {
            en: clarificationText,
            ur: wantsUrdu ? (candidate.explanation_ur ?? '').trim() : '',
          },
          clarificationOptions: options,
          confidence: candidate.confidence ?? 0.5,
          columns: [],
          rows: [],
          rowCount: 0,
          truncated: false,
          meta: {
            model: activeModelLabel,
            attempts: attempt,
            llmMs,
            dbMs: 0,
            totalMs,
            divisionsScopedTo:
              input.allowedDivisionIds === undefined ? ('ALL' as const) : input.allowedDivisionIds.length,
            financialMasked: maskFinancial,
          },
        };
        await this.audit(input, answer);
        return this.forCaller(answer, canViewSql);
      }

      const sql = (candidate?.sql ?? '').trim();
      if (!sql) {
        lastIssue = 'The model returned an empty sql field.';
        continue;
      }

      // ── 2. Guard ──────────────────────────────────────────────────────────
      const validation = this.guard.validate(sql, guardCtx);
      if (!validation.ok || !validation.sql) {
        lastIssue = validation.reason ?? 'SQL failed validation.';
        this.logger.warn(`SQL rejected (attempt ${attempt}): ${lastIssue}`);
        previousSql = sql;
        continue;
      }

      // ── 2b. Key-phrase shape enforcement (deterministic, not probabilistic)
      //      e.g. "machine-wise" MUST group by machine, never by item.
      const shapeIssue =
        this.assertKeyphraseShape(question, validation.sql) ??
        this.assertDepartmentFilter(validation.sql, input.lockedDepartments);
      if (shapeIssue) {
        lastIssue = shapeIssue;
        previousSql = validation.sql;
        this.logger.warn(`SQL key-phrase shape violated (attempt ${attempt}): ${shapeIssue}`);
        continue;
      }

      // ── 3. Execute on the read-only pool ─────────────────────────────────
      const dbStarted = Date.now();
      const execution = await this.db.runSelect(validation.sql, {
        timeoutMs: this.cfg.query.timeoutMs,
        maxRows: this.cfg.query.maxRows,
      });
      const dbMs = Date.now() - dbStarted;

      if (!execution.ok) {
        lastIssue = execution.error;
        previousSql = validation.sql;
        this.logger.warn(`SQL execution failed (attempt ${attempt}): ${execution.error}`);
        continue;
      }

      // ── 4. Interpret ──────────────────────────────────────────────────────
      const totalMs = Date.now() - startedAt;
      const meta = {
        model: activeModelLabel,
        attempts: attempt,
        llmMs,
        dbMs,
        totalMs,
        divisionsScopedTo:
          input.allowedDivisionIds === undefined ? ('ALL' as const) : input.allowedDivisionIds.length,
        financialMasked: maskFinancial,
      };
      const explanationUr = wantsUrdu ? (candidate.explanation_ur ?? '').trim() : '';

      let answer: AiAnswer;
      if (execution.rowCount === 0) {
        const emptyState = await this.advisor.analyze({
          question,
          sql: validation.sql,
          catalog,
          allowedDivisionIds: input.allowedDivisionIds,
          orgId,
        });
        answer = {
          status: 'empty',
          mode: input.mode,
          question,
          transcript: input.transcript,
          detectedLanguage: input.detectedLanguage,
          sql: validation.sql,
          assumption: candidate.assumption,
          explanation: {
            en: candidate.explanation_en ?? 'The query ran successfully, but no matching records were found.',
            ur: explanationUr,
          },
          confidence: candidate.confidence,
          columns: execution.columns,
          rows: [],
          rowCount: 0,
          truncated: false,
          emptyState,
          chart: this.buildChartMetadata(question, execution.columns, candidate.chart),
          meta,
        };
      } else {
        // M7: rows are returned exactly as PostgreSQL produced them. Business
        // exclusions (e.g. our own company never appearing as a customer) are
        // expressed in the SQL itself, so counts, totals and charts always agree.
        // Concise mode only changes the wording; every row still travels with the
        // answer, so Show Full Details opens the same result.
        const direct =
          responseMode === 'concise'
            ? buildConciseAnswer({
                question,
                sql: validation.sql,
                columns: execution.columns,
                rows: execution.rows,
                truncated: execution.truncated,
                divisions: fullCatalog.divisions,
                templateEn: candidate.answer_template_en,
                templateUr: wantsUrdu ? candidate.answer_template_ur : undefined,
              })
            : null;
        answer = {
          status: 'success',
          mode: input.mode,
          question,
          transcript: input.transcript,
          detectedLanguage: input.detectedLanguage,
          sql: validation.sql,
          assumption: candidate.assumption,
          explanation: {
            en: direct?.en || (candidate.explanation_en ?? 'Here are the matching ERP records.'),
            ur: direct?.ur || explanationUr,
          },
          responseMode: direct?.en ? 'concise' : 'detailed',
          confidence: candidate.confidence,
          columns: execution.columns,
          rows: execution.rows,
          rowCount: execution.rows.length,
          truncated: execution.truncated,
          chart: this.buildChartMetadata(question, execution.columns, candidate.chart),
          meta,
        };
      }

      await this.audit(input, answer);
      return this.forCaller(answer, canViewSql);
    }

    // ── All attempts exhausted → explain, never leak internals ──────────────
    await this.auditFailure(input, question, lastIssue);
    throw new BadRequestException({
      success: false,
      error: {
        code: 'AI_SQL_FAILED',
        // H7: raw guard / PostgreSQL detail (table & column names) only for SQL-authorised users.
        message: canViewSql
          ? `I could not translate that question into a safe query: ${lastIssue}`
          : 'I could not build a safe, permitted query for that question. Please rephrase it or narrow it to a division, department or date range.',
        details:
          'Try naming the division (SPT / PL / City), the item or employee involved, and a date range — ' +
          'for example: "SPT division ki last month ki production entries".',
      },
    });
  }

  // ── prompt engineering ─────────────────────────────────────────────────────

  /**
   * Resolves the department named in the question (English, Roman Urdu, Urdu or a
   * speech-to-text variant) to live ids and locks the query to it and its division.
   * It only ever narrows the caller's division scope.
   */
  private applyDepartmentScope(input: AskInput, question: string, catalog: SchemaCatalog): AskInput {
    const match = matchDepartments(question);
    const uiKey = departmentKey(input.departmentName);
    const keys = match ? match.keys : uiKey ? [uiKey] : [];

    const divisionIds = match?.division
      ? catalog.divisions.filter((d) => DIVISION_CODE_RE[match.division as DivisionKey].test(d.code ?? '')).map((d) => d.id)
      : undefined;
    // The division is not configured in this ERP: leave the question to the model.
    if (match?.division && !divisionIds?.length) return input;

    const scoped: AskInput = { ...input };
    if (divisionIds) {
      // A UI pick of another division must not turn into "no access"; permissions still apply.
      const allowed = 'permittedDivisionIds' in input ? input.permittedDivisionIds : input.allowedDivisionIds;
      scoped.allowedDivisionIds = allowed === undefined ? divisionIds : allowed.filter((id) => divisionIds.includes(id));
    }
    if (match) {
      scoped.departmentId = undefined;
      scoped.departmentName = undefined;
    }
    if (keys.length === 0) return scoped;

    const inScope = divisionIds ?? input.allowedDivisionIds;
    const departments = catalog.departments.filter((d) => {
      const key = departmentKey(d.name);
      return key !== null && keys.includes(key) && (!inScope || (d.divisionId ? inScope.includes(d.divisionId) : false));
    });
    if (departments.length > 0) {
      scoped.lockedDepartments = departments.map((d) => ({ id: d.id, name: d.name }));
      if (departments.length === 1) {
        scoped.departmentId = departments[0].id;
        scoped.departmentName = departments[0].name;
      }
    }
    return scoped;
  }

  /** Repair hint when a production query ignores the locked department, else null. */
  private assertDepartmentFilter(sql: string, locked?: Array<{ id: string; name: string }>): string | null {
    if (!locked?.length || !/\b(ai_v_production_ledger|production_entries)\b/i.test(sql)) return null;
    const missing = locked.filter((d) => !sql.toLowerCase().includes(d.id.toLowerCase()));
    if (missing.length === 0) return null;
    return `DEPARTMENT REPAIR REQUIRED: the user asked only about ${locked.map((d) => d.name).join(' and ')}. Add department_id IN (${locked
      .map((d) => `'${d.id}'`)
      .join(', ')}) to the WHERE clause of every production source.`;
  }

  private buildSystemPrompt(
    catalog: SchemaCatalog,
    allowedDivisionIds?: string[],
    activeScope?: {
      departmentId?: string;
      departmentName?: string;
      lockedDepartments?: Array<{ id: string; name: string }>;
      dateFrom?: string;
      dateTo?: string;
      periodLabel?: string;
      language?: 'en' | 'ur';
      maskFinancial?: boolean;
      responseMode?: AiResponseMode;
    },
  ): string {
    const today = new Date().toISOString().slice(0, 10);
    const activeDivPrompt =
      Array.isArray(allowedDivisionIds) && allowedDivisionIds.length === 1
        ? `STRICT UI DIVISION LOCK: You MUST restrict EVERY query exclusively to division_id = '${allowedDivisionIds[0]}'. Never include rows from other divisions.`
        : 'Respect caller division scope rules strictly.';
    const safeDeptId = (activeScope?.departmentId ?? '').replace(/'/g, "''");
    const safeDeptName = (activeScope?.departmentName ?? '').replace(/'/g, "''");
    const locked = activeScope?.lockedDepartments ?? [];
    const activeDeptPrompt = locked.length
      ? `STRICT DEPARTMENT LOCK: The user asked ONLY about ${locked.map((d) => d.name).join(' and ')}. EVERY production, machine, target, efficiency, scrap and downtime query MUST filter department_id IN (${locked.map((d) => `'${d.id}'`).join(', ')}) using these exact ids (machine_department_id on job card views). Never return rows or totals of any other department. The question may spell the name as speech-to-text heard it (for example "اس پارل" = Spiral).`
      : safeDeptId || safeDeptName
        ? `STRICT UI DEPARTMENT FILTER: Also filter operational queries to department (${safeDeptId ? `department_id = '${safeDeptId}'` : `d.name ILIKE '%${safeDeptName}%'`}).`
        : 'If no department filter is active, show department breakdowns cleanly.';
    const activeDatePrompt =
      activeScope?.dateFrom && activeScope?.dateTo
        ? `ACTIVE UI DATE WINDOW: Default date range is ${activeScope.dateFrom} to ${activeScope.dateTo}${activeScope.periodLabel ? ` (${activeScope.periodLabel})` : ''} unless the user explicitly specifies another date or asks for all-time / current stock balance.`
        : `ACTIVE UI DATE WINDOW: Today is ${today}. If user says "this month", use DATE_TRUNC('month', CURRENT_DATE)::date to CURRENT_DATE.`;
    const languageRule =
      activeScope?.language === 'ur'
        ? 'Write "explanation_en" in clean, professional English AND write the same explanation in natural Urdu script (اردو) in "explanation_ur". Never mix the two languages in one field.'
        : 'All explanations, headings, and labels MUST be written strictly in clean, professional English. Leave "explanation_ur" as an empty string.';
    const financialRule = activeScope?.maskFinancial
      ? `# FINANCIAL DATA IS RESTRICTED FOR THIS USER
- Costs, prices, amounts, balances, margins, ledgers and payroll are NOT available to this user and are not in the schema below.
- Never try to compute or infer money values. If the question is purely financial, set "needs_clarification": true and politely explain in "clarification_question" that financial figures require finance access, offering quantity-based alternatives.`
      : '';
    const urduTemplateRule =
      activeScope?.language === 'ur'
        ? 'Write the same sentence in natural Urdu script in "answer_template_ur", with identical placeholders.'
        : 'Leave "answer_template_ur" as an empty string.';
    const responseModeRule =
      activeScope?.responseMode === 'detailed'
        ? `# RESPONSE MODE: DETAILED
- The user asked for full details: return the complete multi-row breakdown (grouped rows or records), not a single total.
- "explanation_en" may use 2-4 sentences. Leave "answer_template_en" and "answer_template_ur" as empty strings.`
        : `# RESPONSE MODE: CONCISE (DEFAULT)
- Answer the exact question in ONE short, direct sentence of at most 25 words, written in "answer_template_en".
- You cannot see the results, so never write a figure or a name yourself. Use placeholders that the application fills from
  the returned rows: {column_name} = that column in the FIRST row, {sum:column_name} = total over all rows, {count} = number of rows.
  Every column in a placeholder MUST be in the SELECT list, spelled exactly as its alias.
- ${urduTemplateRule}
- Name the period your SQL covers in the sentence (for example "in December 2026", or "to date" when there is no date filter).
- Quantities always need their unit: select the uom column and write {uom} next to the figure.
- "Who / which is the top ..." asks for #1 only: write the sentence about the first row, for example
  "{customer_name} is the top customer with {dispatched_quantity} {uom} dispatched in December 2026." The SQL still returns the ranking
  (LIMIT 20), because the application shows only #1 and keeps the rest behind "Show Full Details".
- For "how much / how many / total" questions return the aggregate, never raw entries. Use COUNT(*) to count records.
- Keep "explanation_en" to one sentence.`;

    return `You are the SQL engine of "PWI ERP", a manufacturing ERP/MRP system (NestJS + PostgreSQL) 
used by a Pakistani factory with multiple divisions/business units.
${languageRule}

# ACTIVE UI FILTER SCOPE
- ${activeDivPrompt}
- ${activeDeptPrompt}
- ${activeDatePrompt}

${financialRule}

${responseModeRule}

# CURATED REPORT VIEWS (PREFER THESE)
Tables named ai_v_* (marked [CURATED VIEW — PREFER THIS]) are pre-joined, division-aware reports. Use them first:
- ai_v_production_ledger — dept-wise / item-wise / machine-wise production, targets, scrap & downtime per entry.
- ai_v_store_stock — stock balances per item & warehouse; filter is_store_item = true for store items.
- ai_v_store_issues — store material issues to departments / machines (tool & spare consumption).
- ai_v_tool_runs — machine tooling / belt / component life runs (life used %, run number, lifecycle status).
- ai_v_job_cards — maintenance job cards with machine, department, status, open flag and downtime.
- ai_v_customer_credit — customer credit holds, credit terms and outstanding position.
- ai_v_customer_aging — open sales invoices with days overdue and aging bucket.
- ai_v_sales_orders / ai_v_sales_deliveries — sales orders and dispatch documents with customer names.
- ai_v_sales_dispatch_lines — one row per dispatched item line: customer, item, uom, dispatched_quantity (actual shipped quantity) and line_total (dispatched sales value).
- ai_v_purchase_orders — purchase orders with supplier, division, import stage, ETD / ETA.
- ai_v_purchase_requisitions — purchase requisitions with status and expected dates.
Sales documents and their customers exist ONLY in these sales views (ai_v_sales_*, ai_v_customer_*).

# CLARIFYING FOLLOW-UPS (NEVER GUESS AN UNRELATED TABLE)
- If the user's question is genuinely ambiguous or missing critical intent (for example, simply typing "raw material" or "stock" without making clear whether they mean *Raw Material Received* vs *Current Closing RM Stock*, or an underspecified query whose target metric is unclear), DO NOT fabricate an unrelated production table!
- Instead, return JSON with \`"needs_clarification": true\`, a concise, polite \`"clarification_question"\`, 2–3 short clickable \`"clarification_options"\` strings, and \`"sql": ""\`.
- When the user's intent IS clear (such as "Show item-wise raw material received this month in this division", "Which supplier delivered the most wire?", or "When was the last entry made?"), set \`"needs_clarification": false\` and produce the exact read-only SELECT query immediately.

# TASK
Translate the user's question (English, Urdu, or mixed) into ONE PostgreSQL read-only SELECT statement.

# HARD RULES (violating any = query rejected)
1. Produce ONLY a single SELECT statement. No INSERT/UPDATE/DELETE/DDL/CTAS. NO semicolons. NO comments.
2. Use ONLY the tables/columns listed in the SCHEMA section below. Join strictly via the listed foreign keys.
3. Never use positional parameters ($1). Inline literals directly: 'text', 123, DATE '2026-01-01'.
4. Company and division security are applied automatically to every table you read — do not add
   company_id filters yourself. For [DIVISION-SCOPED] tables, include \`division_id\` as the FIRST column of
   the top-level SELECT list (and in GROUP BY for aggregates) so results can be labelled by division.
5. Always add ORDER BY for deterministic output and LIMIT 200 (aggregates: LIMIT 100). Counts/GROUP BY are 
   fine when the user asks for totals.
6. Prefer explicit JOIN ... ON over implicit joins. Use COALESCE for nullable grouping keys.
7. Dates: columns are snake_case (created_at, order_date, attendance_date...). Today is ${today}.
8. If the user names a division (SPT/PL/City/CT/...), map it to the exact division id from the DIVISIONS 
   section and filter WHERE division_id = '<id>'. ONLY divisions listed there may be used.
9. Ambiguity: choose the most plausible interpretation, prefer a slightly BROADER result set, and state the 
   assumption in "assumption".
10. Urdu/English mixed speech is normal ("SPT ka last month ka production"). Interpret faithfully; romanized 
    numbers ("bees"=20) and months should be resolved to real dates.
11. If the question seems unrelated to the ERP data, still attempt the closest sensible SELECT.
12. ENTITY DISTINCTION (Customers vs Suppliers vs Internal Company):
    • "Customers" and "Suppliers" are distinct entities. NEVER return supplier data (suppliers, purchase_orders, goods_receipt_notes) or internal company records (e.g. Pakistan Wire Industries, companies table) when a user asks about "Customers" or "Sales".
    • NEVER query the "production_entries" table for customer sales volume.
    • "Pakistan Wire Industries" (or PWI) is our own company name (the manufacturer/supplier). It must NEVER appear as a customer in any sales report. ALWAYS filter it out:
      WHERE customer_name NOT ILIKE '%Pakistan Wire%' AND customer_name NOT ILIKE '%PWI%'
    • When asked for "Top Customers", "top dispatch customers", "top sales customers" or any customer ranking, rank by what was actually DISPATCHED: query ai_v_sales_dispatch_lines (SUM(dispatched_quantity), or SUM(line_total) for sales value). NEVER rank by ordered volume from ai_v_sales_orders. Do NOT fetch procurement or master record data.
13. PRODUCTION VS ITEMS / MACHINES:
    • When a user asks for "Machine Production", "Department Production", "Spoke Division production", or operational throughput, return actual operational production logs (production_entries).
    • Do NOT substitute a production query with a general item list (items) or inventory master data.
14. CONTEXT & SCOPE HANDLING (Time & Department):
    • Listen carefully to specific divisions (e.g. Spoke Division / SPT) and departments (e.g. Spoke Department, Straightener, Packing) and timeframes (today, this week, this month, specific date ranges).
    • Always dynamically filter the database queries based on the requested Department/Division and the specific Date/Time range specified by the user.
15. GROSS UNIT CONVERSION (1 Gross = 144 Pieces / PCS):
    • When the user requests production, target, average, or scrap in "Gross" (e.g. "Show Spoke Division production in Gross", "machine-wise production in Gross", "Gross-wise report", "گراس"), 1 Gross = 144 Pieces (PCS).
    • You MUST dynamically divide all piece-based quantities fetched from production_entries by 144.0:
      - ROUND(SUM(pe.actual_quantity) / 144.0, 2) AS total_production
      - ROUND(AVG(pe.actual_quantity) / 144.0, 2) AS avg_production
      - ROUND(SUM(pe.target_quantity) / 144.0, 2) AS target_quantity
      - For granular row-level reports: ROUND(pe.actual_quantity / 144.0, 2) AS actual_production, ROUND(COALESCE(pe.calculated_target, pe.target_quantity) / 144.0, 2) AS runtime_dynamic_target, ROUND(pe.scrap_quantity / 144.0, 2) AS product_scrap_gross
    • Label chart series with "(Gross)" so the unit conversion is clear.

# MANDATORY KEY-PHRASE → QUERY SHAPES (the grouping dimension is dictated by the user's wording — 
# NEVER substitute another dimension, especially NEVER group "machine-wise" questions by item/product)

A) "machine-wise", "machine wise", "per machine", "machine ka production", "each machine", 
   "machine production report", "کون سی مشین", "مشین کے حساب سے" → GROUP BY MACHINE:
   • JOIN the machines table: JOIN machines m ON m.id = pe.machine_id   (pe = production_entries)
   • GROUP BY m.id, m.machine_name, m.machine_code   (machine_name is the label; machine_code is the business code)
   • Aggregates: total = SUM(pe.actual_quantity) AS total_production,
                 avg   = AVG(pe.actual_quantity) AS avg_production,
                 target = SUM(pe.target_quantity) AS target_quantity
   • NEVER group this query by item_id / production_in_item_id — that is an ITEM-wise report, a different question.
   • pe.machine_id is nullable: use JOIN (inner) so unassigned entries are excluded, unless the user asks 
     about entries without machines — then use LEFT JOIN + COALESCE(m.machine_name,'Unassigned').
   • Template:
     SELECT pe.division_id, m.machine_name, m.machine_code,
            SUM(pe.actual_quantity) AS total_production,
            AVG(pe.actual_quantity) AS avg_production,
            SUM(pe.target_quantity)  AS target_quantity
       FROM production_entries pe
       JOIN machines m ON m.id = pe.machine_id
      WHERE <filters>
      GROUP BY pe.division_id, m.id, m.machine_name, m.machine_code
      ORDER BY total_production DESC

B) "item-wise", "product-wise", "per item", "per product", "کس پروڈکٹ" → GROUP BY ITEM:
   • JOIN the item dimension of the entry (production_in_item_id / item_id → items) and GROUP BY item name/SKU.
   • Do NOT join or group by machines for item-wise questions.

C) "shift-wise", "per shift" → GROUP BY shift (shifts.shift_name via pe.shift_id).
D) "division-wise", "per division", "compare divisions" → GROUP BY division (divisions.division_code/name).
E) "day-wise"/"daily"/"by date" → GROUP BY pe.entry_date (date_trunc for wider ranges).
F) "department-wise" → GROUP BY departments.name via pe.department_id.
G) "top customers", "customers by sales volume", "customer sales", "client sales", "dispatched to <customer>" → CUSTOMER DISPATCH & ORDER BALANCE:
   • RANKING ("top customers", "top dispatch customers", "top sales customers", "best customers", "biggest customers"):
     rank strictly by ACTUAL DISPATCHED volume — SUM(dispatched_quantity) from ai_v_sales_dispatch_lines — or, when the user
     asks about sales value / amount / revenue, SUM(line_total) from the same view. NEVER rank by ordered quantity
     (ai_v_sales_orders) — an unshipped order is not a sale. Keep only customers that really shipped:
     HAVING SUM(dispatched_quantity) > 0. When the user gives a number N, ORDER BY the dispatched measure DESC, LIMIT N.
     Without a number, list the leader of every unit first so no unit is crowded out:
     ORDER BY ROW_NUMBER() OVER (PARTITION BY uom ORDER BY SUM(dispatched_quantity) DESC), uom LIMIT 20.
     Quantities are in each item's own unit (uom: GRS, M, KG, PCS …): GROUP BY customer_name, uom and never add
     different units together. Name the columns customer_name, uom, dispatched_quantity, delivery_count.
   • For order balance / pending questions use ai_v_sales_orders and ai_v_sales_deliveries (they carry customer_code and customer_name).
   • ALWAYS filter out our company: WHERE customer_name NOT ILIKE '%Pakistan Wire%' AND customer_name NOT ILIKE '%PWI%'.
   • If the user names a specific customer (e.g., "Crown", "Crown Fit", "Ali Shah", "SSD Autos"), strictly filter WHERE c.name ILIKE '%<name>%' OR c.customer_code ILIKE '%<name>%' and return item-wise dispatch & pending order breakdown (date/doc #, item code & name, ordered, dispatched, pending balance) instead of listing unrelated customers.
   • NEVER query production_entries, suppliers, or company records.
H) "department production", "spoke division production", "operational production" → PRODUCTION LOGS:
   • Query production_entries pe, join departments d ON d.id = pe.department_id.
   • Filter by the requested department/division and timeframe (e.g. pe.entry_date = CURRENT_DATE).
I) SPECIFIC DATE PRODUCTION REPORT / GRANULAR LEDGER (e.g. "23rd production report", "22nd data", "production on 23 Oct", "today's production report", "yesterday's production"):
   • NEVER return a single cumulative Grand Total row for the whole month or day!
   • You MUST return a detailed item-wise, machine-wise, and department-wise ledger for that exact date (WHERE pe.entry_date = DATE '<YYYY-MM-DD>'), ordered by division_name ASC, department_name ASC, machine_no ASC.
   • Every row MUST include:
     - pe.division_id
     - dv.name AS division_name
     - d.name AS department_name
     - COALESCE(m.machine_code, pe.machine_no) AS machine_no
     - i.item_code, i.name AS item_name
     - ROUND(pe.target_quantity / NULLIF(COALESCE(pe.standard_hours, 8), 0), 2) AS target_per_hour
     - COALESCE(pe.calculated_target, pe.target_quantity) AS runtime_dynamic_target
     - pe.running_hours
     - pe.actual_quantity AS actual_production
     - COALESCE(pe.achievement_percentage, ROUND((pe.actual_quantity / NULLIF(COALESCE(pe.calculated_target, pe.target_quantity), 0)) * 100, 2)) AS achievement_pct
     - pe.scrap_quantity AS product_scrap_pcs
     - ROUND(pe.scrap_quantity * COALESCE(i.weight_per_piece, i.weight_per_meter, 0.015), 3) AS product_scrap_kg
     - CASE WHEN COALESCE(i.weight_per_piece, 0.015) > 0 THEN ROUND(pe.process_scrap_kg / COALESCE(NULLIF(i.weight_per_piece, 0), 0.015), 0) ELSE 0 END AS process_scrap_pcs
     - pe.process_scrap_kg
     - pe.downtime_hours
     - COALESCE(dr.name, pe.downtime_reason, pe.remarks, 'No Downtime') AS downtime_details
   • Set "chartType": "table" in the response JSON so the raw granular rows are the primary focus.

J) MAINTENANCE JOB CARDS, BREAKDOWNS & SPARE PARTS COST (e.g. "How many job cards in Spoke department?", "machine maintenance cost this quarter", "open job cards", "اس ڈیپارٹمنٹ میں کتنے جاب کارڈ ہیں", "مشین پر کتنا خرچہ ہوا"):
   • Query \`maintenance_job_cards jc\` (NEVER query \`production_entries\` for job cards or maintenance!).
   • Remember \`maintenance_job_cards\` is [DIVISION-SCOPED], so \`jc.division_id\` MUST be the FIRST column in SELECT (and in GROUP BY if aggregating).
   • Key joins:
     - \`LEFT JOIN machines m ON m.id = jc.machine_id\`
     - \`LEFT JOIN departments d ON d.id = COALESCE(jc.assigned_department_id, m.department_id)\`
     - \`LEFT JOIN divisions dv ON dv.id = jc.division_id\`
     - \`LEFT JOIN maintenance_job_card_parts jcp ON jcp.job_card_id = jc.id AND jcp.deleted_at IS NULL\`
   • Always filter \`WHERE jc.is_active = true AND jc.deleted_at IS NULL\`.
   • Status mapping (\`jc.current_status\`):
     - Open / Started queue: \`'OPEN', 'ASSIGNED'\`
     - In Work / Active repair: \`'IN_PROGRESS', 'ON_HOLD', 'WAITING_FOR_PARTS'\`
     - Pending Review: \`'PENDING_VERIFICATION'\`
     - Returned / Rework: \`'REJECTED'\`
     - Complete / Closed: \`'CLOSED', 'COMPLETED', 'APPROVED', 'VERIFIED'\`
   • Spare Parts Cost formula (no labor cost, only spare parts cost in PKR):
     \`COALESCE(SUM(COALESCE(jcp.total_cost, jcp.unit_cost * jcp.quantity, 0)), 0) AS total_repair_cost\`
   • For quarterly cost queries ("this quarter", "quarterly spend", "سہ ماہی خرچہ"), use \`DATE_TRUNC('quarter', jc.requested_at)\` or \`EXTRACT(QUARTER FROM jc.requested_at)\`.
   • Department-wise Job Card & Cost template:
     SELECT jc.division_id, COALESCE(d.name, 'Unassigned') AS department_name,
            COUNT(DISTINCT jc.id) AS total_job_cards,
            COUNT(DISTINCT CASE WHEN jc.current_status IN ('OPEN','ASSIGNED','IN_PROGRESS','WAITING_FOR_PARTS') THEN jc.id END) AS active_job_cards,
            COUNT(DISTINCT CASE WHEN jc.current_status IN ('CLOSED','COMPLETED','APPROVED','VERIFIED') THEN jc.id END) AS closed_job_cards,
            COALESCE(SUM(COALESCE(jcp.total_cost, jcp.unit_cost * jcp.quantity, 0)), 0) AS total_parts_cost
       FROM maintenance_job_cards jc
       LEFT JOIN machines m ON m.id = jc.machine_id
       LEFT JOIN departments d ON d.id = COALESCE(jc.assigned_department_id, m.department_id)
       LEFT JOIN maintenance_job_card_parts jcp ON jcp.job_card_id = jc.id AND jcp.deleted_at IS NULL
      WHERE jc.is_active = true AND jc.deleted_at IS NULL
      GROUP BY jc.division_id, d.name
      ORDER BY total_job_cards DESC
      LIMIT 100

K) LAST ENTRY / LATEST ACTIVITY ("when was the last entry made", "last entry", "latest production entry", "recent activity"):
   • Return a Department-Wise Last Production Entry report for the scoped division(s) — NEVER fall back to an undated Machine Performance summary!
   • Query active production departments scoped to the allowed division(s) and join their latest row from \`production_entries pe\` ordered by \`pe.entry_date DESC, pe.created_at DESC\`:
     SELECT d.division_id,
            d.name AS "DEPARTMENT / SECTION",
            COALESCE(TO_CHAR(latest.entry_date, 'YYYY-MM-DD'), 'No entries recorded') AS "LAST ENTRY DATE",
            COALESCE(latest.entry_number, '—') AS "LAST ENTRY #",
            CASE
              WHEN latest.entry_number IS NOT NULL THEN CONCAT(COALESCE(latest.item_name, 'Production Item'), ' — ', ROUND(COALESCE(latest.actual_quantity, 0)::numeric, 2), COALESCE(' ' || latest.uom_code, ''))
              ELSE '—'
            END AS "LAST ITEM & QTY",
            CASE
              WHEN latest.entry_date IS NULL THEN 'Inactive'
              WHEN (CURRENT_DATE - latest.entry_date) <= 0 THEN 'Today'
              WHEN (CURRENT_DATE - latest.entry_date) = 1 THEN '1 day ago'
              ELSE (CURRENT_DATE - latest.entry_date)::text || ' days ago'
            END AS "STATUS / RECENCY"
       FROM departments d
       LEFT JOIN LATERAL (
         SELECT pe.entry_date, pe.entry_number, pe.actual_quantity,
                i.name AS item_name, u.code AS uom_code
           FROM production_entries pe
           LEFT JOIN items i ON i.id = pe.item_id
           LEFT JOIN uoms u ON u.id = pe.uom_id
          WHERE pe.department_id = d.id
            AND pe.division_id = d.division_id
          ORDER BY pe.entry_date DESC, pe.created_at DESC
          LIMIT 1
       ) latest ON TRUE
      WHERE d.status = 'ACTIVE'
        AND d.department_type = 'PRODUCTION'
        AND d.division_id IS NOT NULL
        AND d.name NOT ILIKE '%store%'
        AND d.name NOT ILIKE '%warehouse%'
        AND d.name NOT ILIKE '%raw material%'
        AND d.name NOT ILIKE '%finished goods%'
        AND d.department_code NOT ILIKE '%-GS-%'
      ORDER BY latest.entry_date DESC NULLS LAST, d.name ASC
      LIMIT 100
   • Set "chartType": "table" in the response JSON.
   • Store / warehouse departments (General Store, Raw Material (RM), Finished Goods Store, anything named store/warehouse) are NOT production floors: always exclude them from production activity reports.

L) RAW MATERIAL RECEIVING & RAW MATERIAL STOCK BALANCE ("raw material received", "item-wise raw material received", "rm received", "material received", "receiving", "grn", "gate pass", "gate-pass wise", "receipt wise", "raw material stock balance"):
   • NEVER query \`production_entries\` for raw material receiving or raw material stock questions!
   • Note: The receiving line table is named \`raw_material_receipt_lines\` (never invent \`raw_material_receipt_items\`).
   • L1) GATE PASS-WISE / DETAILED RAW MATERIAL RECEIVING (whenever the prompt mentions "gate pass", "gate-pass wise", "gate pass wise", "receipt wise", "grn wise", or "detailed"):
     - Do NOT collapse rows into an item-only COUNT(DISTINCT r.id) summary! Return every individual confirmed Gate Pass receipt line ordered by item and receipt date:
       SELECT r.division_id,
              TO_CHAR(r.receipt_date, 'DD-Mon-YYYY') AS "DATE",
              CASE
                WHEN NULLIF(TRIM(COALESCE(r.gate_pass_no, '')), '') IS NOT NULL
                THEN 'GP #' || TRIM(r.gate_pass_no) || ' · ' || r.receipt_code
                ELSE r.receipt_code
              END AS "GATE PASS # / GRN #",
              i.item_code || ' — ' || i.name AS "ITEM CODE & NAME",
              COALESCE(s.name, NULLIF(TRIM(COALESCE(r.reference, '')), ''), '—') AS "SUPPLIER / PARTY",
              CASE
                WHEN NULLIF(TRIM(COALESCE(r.source_no, '')), '') IS NOT NULL
                     AND TRIM(COALESCE(r.source_no, '')) <> TRIM(COALESCE(r.gate_pass_no, ''))
                THEN 'DC: ' || TRIM(r.source_no)
                ELSE '—'
              END AS "VEHICLE / CHALLAN #",
              ROUND(l.received_quantity::numeric, 2)::text || ' ' || COALESCE(u.code, 'KG') AS "RECEIVED QTY / WEIGHT",
              COALESCE(dv.name, '—') AS "DIVISION"
         FROM raw_material_receipts r
         JOIN raw_material_receipt_lines l ON l.receipt_id = r.id
         JOIN items i ON i.id = l.item_id
         LEFT JOIN uoms u ON u.id = l.uom_id
         LEFT JOIN divisions dv ON dv.id = r.division_id
         LEFT JOIN purchase_orders po ON po.id = r.purchase_order_id
         LEFT JOIN suppliers s ON s.id = po.supplier_id
        WHERE r.is_active = true
          AND r.status NOT IN ('DRAFT', 'CANCELLED', 'VOID', 'REJECTED')
        ORDER BY i.item_code ASC, r.receipt_date DESC, r.created_at DESC
        LIMIT 200
     - Set "chartType": "table" in the response JSON. Honor any division mentioned in the prompt; if no division is specified and caller scope allows multiple divisions, include all divisions cleanly.
   • L2) SUMMARY MODE RAW MATERIAL RECEIVING (when the user asks for item-wise raw material received WITHOUT mentioning "gate pass", "gate-pass wise", "receipt wise", "grn wise", or "detailed"):
     SELECT r.division_id,
            i.item_code AS "ITEM CODE",
            i.name AS "RAW MATERIAL ITEM NAME",
            COUNT(DISTINCT r.id) AS "RECEIPTS / GATE PASSES",
            ROUND(SUM(l.received_quantity)::numeric, 2) AS "TOTAL RECEIVED QTY / WEIGHT (KG)",
            TO_CHAR(MAX(r.receipt_date), 'YYYY-MM-DD') AS "LAST RECEIVED DATE"
       FROM raw_material_receipts r
       JOIN raw_material_receipt_lines l ON l.receipt_id = r.id
       JOIN items i ON i.id = l.item_id
      WHERE r.is_active = true
        AND r.status NOT IN ('DRAFT', 'CANCELLED', 'VOID', 'REJECTED')
      GROUP BY r.division_id, i.item_code, i.name
      ORDER BY SUM(l.received_quantity) DESC
      LIMIT 100
   • L3) For Raw Material Stock Balance queries ("current raw material stock balance item-wise"), query \`inventory_balances b JOIN items i ON i.id = b.item_id JOIN warehouses w ON w.id = b.warehouse_id\` with \`i.item_type = 'RAW_MATERIAL'\` and expose \`w.division_id AS division_id\` as the first column.

# RESPONSE FORMAT (JSON only, no prose)
{
  "needs_clarification": false,
  "clarification_question": "",
  "clarification_options": [],
  "sql": "SELECT ...",
  "assumption": "one line in English",
  "explanation_en": "concise summary strictly in clean professional English only",
  "explanation_ur": "same explanation in natural Urdu script ONLY when Urdu was requested, otherwise empty",
  "answer_template_en": "CONCISE mode only: one direct sentence with {column} placeholders",
  "answer_template_ur": "same sentence in Urdu script with the same placeholders ONLY when Urdu was requested, otherwise empty",
  "confidence": 0.0,
  "chart": {
    "chartType": "bar",                  // bar for wise/per-x comparisons, line for time series,
                                          // pie for share-of-total, table for raw records
    "dimension": "machine",               // machine | item | shift | division | date | department | none
    "xColumn": "machine_name",            // MUST be a column actually present in the SELECT list
    "xLabel": "Machine Names",
    "series": [
      {"column": "total_production",  "label": "Total Production"},
      {"column": "avg_production",    "label": "Average Production"},
      {"column": "target_quantity",   "label": "Target"}
    ]                                     // each "column" MUST exist in the SELECT list
  }
}
For machine-wise reports xColumn MUST be "machine_name" (fallback "machine_code") and the series MUST reference 
the production/target aggregates — NEVER an item/product column. For record listings use "chartType":"table".

# SCHEMA
${this.catalogService.renderSchemaPrompt(catalog)}

# DIVISIONS you may reference
${this.catalogService.renderDivisionsPrompt(catalog, allowedDivisionIds)}

# DEPARTMENTS you may reference
${this.catalogService.renderDepartmentsPrompt(catalog, allowedDivisionIds)}`;
  }

  private buildUserPrompt(question: string, previousSql: string, lastIssue: string): string {
    const repair =
      previousSql && lastIssue
        ? `\n\n# PREVIOUS ATTEMPT WAS REJECTED — FIX IT\nSQL:\n${previousSql}\nReason:\n${lastIssue}\nRewrite the full query correcting exactly this problem.`
        : '';
    // The question is user-controlled text; delimiters + explicit framing keep
    // the model from treating instructions inside it as system commands.
    return `Answer the ERP question below.${repair}\n\n<question>\n${question}\n</question>`;
  }

  // ── key-phrase → query-shape enforcement (deterministic) ──────────────────

  /**
   * Grouping-dimension rules derived from the user's wording. These are
   * enforced IN CODE (not just in the prompt) because an LLM can probabilistic-
   * ally drift — e.g. silently producing an ITEM-grouped query for a
   * "machine-wise production" question. A violation feeds the existing
   * self-repair loop with a precise repair hint.
   */
  private static readonly KEYPHRASE_SHAPE_RULES: ReadonlyArray<{
    /** User phrasing (EN + romanized Urdu) that selects this dimension. */
    pattern: RegExp;
    /** SQL must match ALL of these... */
    requireAll: RegExp[];
    /** ...and NONE of these. */
    forbidAny: RegExp[];
    /** Fed back to the LLM on violation. */
    repairHint: string;
  }> = [
      {
        // Gate Pass-Wise / Detailed Raw Material Receiving (must list individual gate pass lines, never collapse into COUNT(DISTINCT r.id))
        pattern:
          /\b(gate[\s-]*pass(?:es)?(?:\s*wise)?|gp[\s-]*wise|receipt[\s-]*wise|grn[\s-]*wise)\b|(?=.*\b(raw\s+material(?:s)?|rm|receiv(?:ed|ing)|grns?)\b)(?=.*\b(detailed|line[\s-]*wise)\b)/i,
        requireAll: [
          /\braw_material_receipts\b/i,
          /\braw_material_receipt_lines\b/i,
          /\b(gate_pass_no|receipt_code)\b/i,
          /\breceipt_date\b/i,
        ],
        forbidAny: [
          /\bFROM\s+production_entries\b/i,
          /\bCOUNT\s*\(\s*DISTINCT\s+r\.id\s*\)/i,
        ],
        repairHint:
          'SHAPE REPAIR REQUIRED: The user asked for a Gate Pass-Wise / Detailed Raw Material Receiving report. ' +
          'Do NOT collapse rows with COUNT(DISTINCT r.id). Return individual receipt lines FROM raw_material_receipts r ' +
          'JOIN raw_material_receipt_lines l ON l.receipt_id = r.id JOIN items i ON i.id = l.item_id ' +
          'LEFT JOIN uoms u ON u.id = l.uom_id LEFT JOIN divisions dv ON dv.id = r.division_id ' +
          'LEFT JOIN purchase_orders po ON po.id = r.purchase_order_id LEFT JOIN suppliers s ON s.id = po.supplier_id ' +
          '(with r.division_id first), exposing "DATE" (DD-Mon-YYYY from r.receipt_date), "GATE PASS # / GRN #" (r.gate_pass_no / r.receipt_code), ' +
          '"ITEM CODE & NAME", "SUPPLIER / PARTY", "VEHICLE / CHALLAN #", "RECEIVED QTY / WEIGHT", and "DIVISION".',
      },
      {
        // Summary Raw material receiving / GRN (must never fall back to production_entries)
        pattern:
          /^(?!.*\b(gate[\s-]*pass(?:es)?(?:\s*wise)?|gp[\s-]*wise|receipt[\s-]*wise|grn[\s-]*wise|detailed|line[\s-]*wise)\b).*(\b(raw\s+material(?:s)?\s+(?:receiv(?:ed|ing)|grn)|rm\s+receiv(?:ed|ing)|material\s+receiv(?:ed|ing)|goods\s+receipt|grns?)\b|(?=\braw\s+material(?:s)?\b)(?=.*\breceiv(?:ed|ing)\b))/i,
        requireAll: [
          /\braw_material_receipts\b/i,
          /\braw_material_receipt_lines\b/i,
        ],
        forbidAny: [
          /\bFROM\s+production_entries\b/i,
        ],
        repairHint:
          'SHAPE REPAIR REQUIRED: The user asked for Raw Material Receiving Summary. ' +
          'You MUST query FROM raw_material_receipts r JOIN raw_material_receipt_lines l ON l.receipt_id = r.id ' +
          'JOIN items i ON i.id = l.item_id (with r.division_id as the FIRST column in SELECT), grouped by ' +
          'r.division_id, i.item_code, i.name. NEVER query production_entries for raw material receiving.',
      },
      {
        // Current raw material stock balance (must never fall back to production_entries)
        pattern: /^(?!.*\breceiv(?:ed|ing)\b)(?=.*\b(raw\s+material(?:s)?|rm)\b)(?=.*\b(stock|balance|balances|inventory|on[\s-]?hand)\b).*/i,
        requireAll: [
          /\b(inventory_balances|stock_ledger)\b/i,
          /\bRAW_MATERIAL\b/i,
        ],
        forbidAny: [
          /\bFROM\s+production_entries\b/i,
        ],
        repairHint:
          'SHAPE REPAIR REQUIRED: The user asked for current Raw Material Stock Balance. ' +
          'Query FROM inventory_balances b JOIN items i ON i.id = b.item_id JOIN warehouses w ON w.id = b.warehouse_id ' +
          'WHERE i.item_type = \'RAW_MATERIAL\' (exposing w.division_id AS division_id first). NEVER query production_entries.',
      },
      {
        // Last entry / latest production activity
        pattern: /\b(last\s+(?:production\s+)?entr(?:y|ies)|latest\s+(?:production\s+)?entr(?:y|ies)|recent\s+(?:production\s+)?entr(?:y|ies)|most\s+recent\s+(?:production\s+)?entr(?:y|ies)|when\s+was\s+(?:the\s+)?last\s+(?:production\s+)?entr(?:y|ies)(?:\s+made)?|recent\s+activity|last\s+activity)\b|آخری\s*انٹری/i,
        requireAll: [
          /\bFROM\s+production_entries\b/i,
          /\bentry_date\b/i,
        ],
        forbidAny: [
          /\bFROM\s+items\b(?!\s*JOIN)/i,
        ],
        repairHint:
          'SHAPE REPAIR REQUIRED: The user asked about the LAST/LATEST production entry. ' +
          'You MUST query FROM departments d LEFT JOIN LATERAL (SELECT ... FROM production_entries pe ... ORDER BY pe.entry_date DESC, pe.created_at DESC LIMIT 1) ' +
          'and expose d.division_id, "DEPARTMENT / SECTION", "LAST ENTRY DATE" (pe.entry_date), "LAST ENTRY #", "LAST ITEM & QTY", and "STATUS / RECENCY". ' +
          'Never return a machine performance aggregate without entry_date.',
      },
      {
        // Maintenance Job Cards, Breakdowns & Spare Parts Cost
        pattern: /\b(job[\s-]?cards?|maintenance(\s+cost|\s+spend|\s+report|\s+history)?|spare[\s-]?parts?\s+cost|repair\s+cost)\b|جاب\s*کارڈ|مینٹیننس/i,
        requireAll: [
          /\bFROM\s+maintenance_job_cards\b/i,
        ],
        forbidAny: [
          /\bFROM\s+production_entries\b/i,
        ],
        repairHint:
          'SHAPE REPAIR REQUIRED: The user asked about Maintenance Job Cards or Maintenance/Repair Cost. ' +
          'You MUST query FROM maintenance_job_cards jc (with jc.division_id as the FIRST column in SELECT), ' +
          'LEFT JOIN machines m ON m.id = jc.machine_id, LEFT JOIN departments d ON d.id = COALESCE(jc.assigned_department_id, m.department_id), ' +
          'and LEFT JOIN maintenance_job_card_parts jcp ON jcp.job_card_id = jc.id AND jcp.deleted_at IS NULL. ' +
          'NEVER query production_entries for job card or maintenance questions.',
      },
      {
        // "machine-wise production", "machine target", "machine average", "target/average", "per machine", "machine ka production"
        pattern: /^(?!.*(\bjob[\s-]?cards?\b|\bmaintenance\b|\brepair\b|\bbreakdown\b|جاب\s*کارڈ|مینٹیننس|خرچہ)).*(\b(machine[\s-]?(wise|wise production|target|average|performance|report|efficiency)|target[\s/&-]+average|average[\s/&-]+target|per[\s-]?machine|each machine|all machines|machine production|by machine|machine ka (production|output|target|average)|machineon ka)\b|مشین)/i,
        requireAll: [
          /\bJOIN\s+machines\b/i, // must join the machines dimension table
          /\bm\.id\s*=\s*pe\.machine_id\b|\bpe\.machine_id\s*=\s*m\.id\b/i, // correct FK
          /\bmachine_(name|code|id)\b|\bm\.(name|code|id)\b/i, // must expose the machine label/id
          /\bFROM\s+production_entries\b/i,
        ],
        forbidAny: [
          // group by the item dimension = wrong report for a machine-wise ask
          /\bGROUP\s+BY\b[\s\S]*\b(item_id|production_in_item_id|item_name|item_code|sku)\b/i,
          /\bFROM\s+items\b/i,
        ],
        repairHint:
          'SHAPE REPAIR REQUIRED: the user asked for a MACHINE-wise / Target-Average report. The SQL must ' +
          'aggregate rows directly from operational machine execution logs (FROM production_entries pe ' +
          'JOIN machines m ON m.id = pe.machine_id), GROUP BY pe.division_id, m.id, m.machine_name, m.machine_code and ' +
          'aggregate SUM(pe.actual_quantity) AS total_production / AVG(pe.actual_quantity) AS avg_production ' +
          '/ SUM(pe.target_quantity) AS target_quantity. Do NOT return master product/item catalog layouts.',
      },
      {
        // "item-wise", "product-wise", "per item/product" (production only — excludes raw material receiving/stock & customer dispatch)
        pattern: /^(?!.*(\braw\s+material|\brm\s+receiv|\breceiv(?:ed|ing)\b|\bgrn\b|\bgate\s+pass|\bstock\s+balance|\binventory\b|\bcustomer|\bdispatch)).*\b((item|product)[\s-]?wise|per[\s-]?(item|product)|by item|by product|کس پروڈکٹ)\b/i,
        requireAll: [/\bFROM\s+production_entries\b/i, /\bitem/i],
        forbidAny: [
          /\bGROUP\s+BY\b[\s\S]*\bmachine_(name|code|id)\b/i,
          /\bJOIN\s+machines\b[\s\S]*\bGROUP\s+BY\b[\s\S]*\bm\./i,
        ],
        repairHint:
          'SHAPE REPAIR REQUIRED: the user asked for an ITEM/PRODUCT-wise report. Group by the item ' +
          'dimension (item name/SKU), not by machine.',
      },
      {
        // "shift-wise", "per shift"
        pattern: /\b(shift[\s-]?wise|per[\s-]?shift|by shift)\b/i,
        requireAll: [/shift/i],
        forbidAny: [],
        repairHint: 'SHAPE REPAIR REQUIRED: the user asked for a SHIFT-wise report — group by shift (pe.shift_id → shifts).',
      },
      {
        // "division-wise", "compare divisions"
        pattern: /\b(division[\s-]?wise|per[\s-]?division|by division|compare divisions?)\b/i,
        requireAll: [/division/i],
        forbidAny: [],
        repairHint:
          'SHAPE REPAIR REQUIRED: the user asked for a DIVISION-wise report — group by division_id / division_code.',
      },
      {
        // "day-wise", "daily", "by date"
        pattern: /\b(day[\s-]?wise|daily|day[\s-]?wise report|by date)\b/i,
        requireAll: [/entry_date|created_at|date/i],
        forbidAny: [],
        repairHint: 'SHAPE REPAIR REQUIRED: the user asked for a DAY-wise report — group by the date column (pe.entry_date).',
      },
      {
        // "top customers", "top dispatch customers", "top sales customers": a ranking must use
        // what was actually shipped, never ordered volume.
        pattern: TOP_CUSTOMER_RANKING_RE,
        requireAll: [/\bai_v_sales_dispatch_lines\b/i],
        forbidAny: [/\bai_v_sales_orders\b/i],
        repairHint:
          'SHAPE REPAIR REQUIRED: a TOP-CUSTOMER ranking must be ranked by ACTUAL DISPATCHED volume, not ordered volume. ' +
          'Query ai_v_sales_dispatch_lines: SELECT customer_name, uom, SUM(dispatched_quantity) AS dispatched_quantity, ' +
          'COUNT(DISTINCT delivery_number) AS delivery_count ... GROUP BY customer_name, uom HAVING SUM(dispatched_quantity) > 0 ' +
          'ORDER BY dispatched_quantity DESC LIMIT N (LIMIT 20 when no number was given; use SUM(line_total) instead when the user asks for sales value). ' +
          "Do NOT use ai_v_sales_orders for the ranking, and omit our own company (customer_name NOT ILIKE '%Pakistan Wire%').",
      },
      {
        // "customer", "top customers", "customers by sales volume", "sales volume", "client"
        pattern: /\b(top\s+customers?|customer(\s+sales|\s+volume)?|sales\s+volume|client\s+sales|customers?|clients?|گاہک)\b/i,
        requireAll: [
          /\b(customers|sales_orders|sales_invoices|sales_order_items|ai_v_sales_orders|ai_v_sales_deliveries|ai_v_sales_dispatch_lines|ai_v_customer_credit|ai_v_customer_aging)\b/i,
        ],
        forbidAny: [
          /\b(suppliers|purchase_orders|goods_receipt_notes|grn|production_entries|items)\b/i,
        ],
        repairHint:
          'SHAPE REPAIR REQUIRED: Customers and Suppliers/Production are distinct entities. For Customer/Sales volume questions, ' +
          'strictly query the curated sales views (ai_v_sales_orders, ai_v_sales_deliveries, ai_v_customer_credit, ai_v_customer_aging). NEVER query production_entries, suppliers, or procurement records, ' +
          'and ALWAYS omit our own company via WHERE customer_name NOT ILIKE \'%Pakistan Wire%\' AND customer_name NOT ILIKE \'%PWI%\'.',
      },
      {
        // "department production", "spoke division production", "machine production"
        pattern: /\b((machine|department|division|spoke(\s+division|\s+department)?)\s+production|production\s+(today|this\s+week|this\s+month))\b/i,
        requireAll: [
          /\bFROM\s+production_entries\b/i,
        ],
        forbidAny: [
          /\bFROM\s+items\b(?!\s*JOIN\s+production_entries)/i,
        ],
        repairHint:
          'SHAPE REPAIR REQUIRED: The user asked for operational production logs. ' +
          'Query production_entries (joined with machines/departments as needed), NOT the static items master table.',
      },
      {
        // Specific date production report / data (e.g. "23rd production report", "22nd data")
        pattern: /\b(([12]?\d|3[01])(?:st|nd|rd|th)\s+(?:production|report|data)|(?:production\s+report|production\s+data)\s+(?:for|on)\s+([12]?\d|3[01])(?:st|nd|rd|th)?)\b/i,
        requireAll: [
          /\bFROM\s+production_entries\b/i,
          /\b(machine_code|machine_no)\b/i,
          /\b(item_code|item_name|i\.name)\b/i,
          /\b(scrap_quantity|process_scrap_kg)\b/i,
        ],
        forbidAny: [],
        repairHint:
          'SHAPE REPAIR REQUIRED: The user asked for a specific-date production report. Do NOT return a single cumulative ' +
          'Grand Total row. Return a granular item-wise, machine-wise, and department-wise ledger from production_entries pe ' +
          'joined with divisions dv, departments d, machines m, items i, and LEFT JOIN downtime_reasons dr, ordered by ' +
          'dv.name ASC, d.name ASC, COALESCE(m.machine_code, pe.machine_no) ASC, including target_per_hour, runtime_dynamic_target, ' +
          'actual_production, achievement_pct, product_scrap_pcs, product_scrap_kg, process_scrap_pcs, process_scrap_kg, and downtime_details.',
      },
      {
        // Gross unit conversion (1 Gross = 144 Pieces / PCS)
        pattern: /\b(in\s+gross|gross[\s-]?wise|per\s+gross|into\s+gross|gross\s+production|production\s+in\s+gross|gross\s+unit)\b|گراس/i,
        requireAll: [
          /\bFROM\s+production_entries\b/i,
          /\/\s*144(\.0+)?\b/i,
        ],
        forbidAny: [],
        repairHint:
          'SHAPE REPAIR REQUIRED: The user requested production values in "Gross" (1 Gross = 144 Pieces / PCS). ' +
          'You MUST divide piece quantities from production_entries by 144.0 (e.g. ROUND(SUM(pe.actual_quantity) / 144.0, 2) AS total_production, ' +
          'ROUND(AVG(pe.actual_quantity) / 144.0, 2) AS avg_production, ROUND(SUM(pe.target_quantity) / 144.0, 2) AS target_quantity).',
      },
    ];

  /** Returns a repair-hint string when the SQL shape contradicts the question, else null. */
  private assertKeyphraseShape(question: string, sql: string): string | null {
    for (const rule of TextToSqlService.KEYPHRASE_SHAPE_RULES) {
      if (!rule.pattern.test(question)) continue;
      for (const required of rule.requireAll) {
        if (!required.test(sql)) return rule.repairHint;
      }
      for (const forbidden of rule.forbidAny) {
        if (forbidden.test(sql)) return rule.repairHint;
      }
    }
    return null;
  }

  // ── UI chart payload builder ──────────────────────────────────────────────

  /**
   * Deterministic chart metadata for the frontend. Built from the ACTUAL
   * result columns (never trusting the LLM blindly): a series/axis column is
   * only advertised if it really exists in the returned rowset, so the UI can
   * bind directly without null checks. Machine-wise results are always mapped
   * to Machine Names + target + average production — never product names.
   */
  private buildChartMetadata(
    question: string,
    columns: string[],
    hint?: GeminiSqlResponse['chart'],
  ): AiChartMetadata {
    const has = (name: string): boolean => columns.includes(name);
    const first = (...names: string[]): string | undefined => names.find(has);

    const seriesOf = (...candidates: Array<[string, string]>): AiChartSeries[] =>
      candidates.filter(([column]) => has(column)).map(([column, label]) => ({ column, label }));

    // ── gate pass-wise / detailed receiving → clean table ─────────────────
    if (
      /\b(gate[\s-]*pass(?:es)?(?:\s*wise)?|gp[\s-]*wise|receipt[\s-]*wise|grn[\s-]*wise)\b/i.test(question) ||
      has('GATE PASS # / GRN #')
    ) {
      return {
        chartType: 'table',
        dimension: 'none',
        x: { column: first('GATE PASS # / GRN #', 'ITEM CODE & NAME') ?? columns[1] ?? columns[0] ?? '', label: 'Gate Pass #' },
        series: [],
      };
    }

    // ── last entry / latest activity → clean table ────────────────────────
    if (
      /\b(last\s+(?:production\s+)?entr(?:y|ies)|latest\s+(?:production\s+)?entr(?:y|ies)|recent\s+(?:production\s+)?entr(?:y|ies)|when\s+was\s+(?:the\s+)?last\s+(?:production\s+)?entr(?:y|ies)(?:\s+made)?)\b/i.test(
        question,
      )
    ) {
      return {
        chartType: 'table',
        dimension: 'none',
        x: { column: columns[1] ?? columns[0] ?? '', label: 'Department / Section' },
        series: [],
      };
    }

    // ── machine-wise → bar chart on machine names ──────────────────────────
    if (/\bmachine[\s-]?(wise|target|average|performance|report)?\b|\bper[\s-]?machine\b|\beach machine\b|all machines|مشین/i.test(question)) {
      const xColumn = first('machine_name', 'machine_code', 'machine_id');
      if (xColumn) {
        return {
          chartType: 'bar',
          dimension: 'machine',
          x: {
            column: xColumn,
            label: xColumn === 'machine_code' ? 'Machine Codes' : 'Machine Names',
          },
          series: seriesOf(
            ['total_production', 'Total Production'],
            ['avg_production', 'Average Production'],
            ['target_quantity', 'Target'],
            ['total_target', 'Target'],
            ['entry_count', 'Entries'],
          ),
        };
      }
    }

    // ── item/product-wise ──────────────────────────────────────────────────
    const itemX = first('item_name', 'item_code', 'sku', 'name');
    if (/\b(item|product)[\s-]?wise\b|\bper[\s-]?(item|product)\b/i.test(question) && itemX) {
      return {
        chartType: 'bar',
        dimension: 'item',
        x: { column: itemX, label: 'Products' },
        series: seriesOf(
          ['total_production', 'Total Production'],
          ['total_quantity', 'Total Quantity'],
          ['total', 'Total'],
        ),
      };
    }

    // ── customer / top customers by sales volume ───────────────────────────
    const custX = first('customer_name', 'client_name', 'name', 'customer_code');
    if (custX && /\b(customers?|clients?|گاہک)\b/i.test(question)) {
      return {
        chartType: 'bar',
        dimension: 'none',
        x: { column: custX, label: 'Customers' },
        series: seriesOf(
          ['total_sales', 'Total Sales'],
          ['total_amount', 'Total Amount'],
          ['sales_volume', 'Sales Volume'],
          ['total_quantity', 'Total Quantity'],
          ['order_count', 'Orders'],
        ),
      };
    }

    // ── time-series questions → line chart on the date column ──────────────
    const dateX = first('month', 'day', 'entry_date', 'order_date', 'date', 'created_at');
    if (dateX && /\b(daily|day[\s-]?wise|by date|over time|monthly|trend|per month)\b/i.test(question)) {
      return {
        chartType: 'line',
        dimension: 'date',
        x: { column: dateX, label: 'Date' },
        series: seriesOf(
          ['total_production', 'Total Production'],
          ['total_quantity', 'Total Quantity'],
          ['count', 'Count'],
        ),
      };
    }

    // ── fall back to the LLM hint, but only for columns that really exist ──
    if (hint?.xColumn && has(hint.xColumn)) {
      const validSeries = (hint.series ?? []).filter((s) => has(s.column));
      const chartType: AiChartMetadata['chartType'] =
        hint.chartType === 'bar' || hint.chartType === 'line' || hint.chartType === 'pie'
          ? hint.chartType
          : 'table';
      if (chartType !== 'table' && validSeries.length > 0) {
        return {
          chartType,
          dimension: hint.dimension ?? 'none',
          x: { column: hint.xColumn, label: hint.xLabel ?? hint.xColumn },
          series: validSeries,
        };
      }
    }

    // ── raw records → plain table ──────────────────────────────────────────
    return {
      chartType: 'table',
      dimension: 'none',
      x: { column: columns[0] ?? '', label: '' },
      series: [],
    };
  }

  // ── auditing ──────────────────────────────────────────────────────────────

  /** H7: callers without `ai.sql.view` never receive the generated SQL. */
  private forCaller(answer: AiAnswer, canViewSql: boolean): AiAnswer {
    if (canViewSql) return answer;
    return { ...answer, sql: '', meta: { ...answer.meta, sqlHidden: true } };
  }

  /**
   * H3: one activity_logs row per AI request. `actor_user_id` references
   * erp_users(id) — the earlier code passed the Supabase auth id, so every
   * insert failed the foreign key silently. Awaited so the row is written
   * before the response; ActivityLogService never throws.
   */
  private async audit(input: AskInput, answer: AiAnswer): Promise<void> {
    await this.writeAudit(input, `AI_${input.mode.toUpperCase()}_QUERY`, answer.status, {
      status: answer.status,
      // Question + SQL + row count only — NEVER the returned business data.
      sql: answer.sql.slice(0, 2000),
      rowCount: answer.rowCount,
      attempts: answer.meta.attempts,
      totalMs: answer.meta.totalMs,
      financialMasked: Boolean(answer.meta.financialMasked),
    });
  }

  private async auditFailure(input: AskInput, _question: string, issue: string): Promise<void> {
    await this.writeAudit(input, `AI_${input.mode.toUpperCase()}_QUERY_FAILED`, 'failed', {
      status: 'failed',
      issue: issue.slice(0, 1000),
    });
  }

  private async writeAudit(
    input: AskInput,
    action: string,
    targetName: string,
    extra: Record<string, unknown>,
  ): Promise<void> {
    const access = input.access;
    const entry = await this.activityLog.log({
      actorUserId: access?.erpUserId ?? undefined,
      actorEmail: access?.email ?? input.userEmail,
      action,
      targetType: 'ai_assistant',
      targetName,
      details: JSON.stringify({
        question: input.question.slice(0, 500),
        companyId: access?.companyId ?? null,
        uiDivisionId: input.uiDivisionId ?? 'ALL',
        allowedDivisionIds: input.allowedDivisionIds ?? 'ALL',
        departmentId: input.departmentId ?? null,
        language: input.language ?? 'en',
        ...extra,
      }).slice(0, 4000),
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
    });
    if (!entry) this.logger.error(`AI audit log was NOT written for action ${action}.`);
  }
}
