/**
 * SQL TABLE-REFERENCE SCANNER (pure functions — no NestJS dependencies).
 *
 * The AI SQL guard must know EVERY relation a generated statement reads, in
 * every form PostgreSQL accepts:
 *
 *   FROM a                      FROM a, b, c          (comma joins)
 *   FROM public.a               FROM a x, auth.b y    (schema-qualified)
 *   JOIN ONLY a / JOIN LATERAL  FROM generate_series(…) g   (functions)
 *   (SELECT … FROM a) in any SELECT list / WHERE / CTE body
 *
 * A regex over `FROM|JOIN <ident>` misses comma joins, so this module uses a
 * small tokenizer that understands literals, quoted identifiers and paren
 * nesting, and records the exact character span of every reference. Those
 * spans let the division guard REWRITE each scoped table at its source
 * (`FROM (SELECT * FROM public.t WHERE division_id IN (…)) AS t`) instead of
 * trusting a column name the model chose to project.
 */

export type SqlTokenType = 'ident' | 'qident' | 'string' | 'number' | 'param' | 'punct' | 'op';

export interface SqlToken {
  type: SqlTokenType;
  /** Raw source text of the token. */
  text: string;
  /** Normalised value: lowercase for bare identifiers/keywords, inner text for "quoted" identifiers. */
  value: string;
  start: number;
  end: number;
}

export interface SqlTableRef {
  /** Schema qualifier, normalised (undefined when unqualified). */
  schema?: string;
  /** Relation (or function) name, normalised. */
  name: string;
  /** True when the reference is a function call in FROM (e.g. generate_series(...)). */
  isFunction: boolean;
  /** Span of the whole reference text (`schema.name`), excluding any alias. */
  start: number;
  end: number;
  /** True when an alias follows the reference (`t x` or `t AS x`). */
  hasAlias: boolean;
}

const IDENT_START = /[A-Za-z_\u0080-￿]/;
const IDENT_PART = /[A-Za-z0-9_$\u0080-￿]/;

/** Tokenize a PostgreSQL statement. Comments are skipped; literals become single tokens. */
export function tokenizeSql(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  const n = sql.length;
  let i = 0;

  while (i < n) {
    const ch = sql[i];

    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // -- line comment
    if (ch === '-' && sql[i + 1] === '-') {
      while (i < n && sql[i] !== '\n') i++;
      continue;
    }
    // /* block comment */ (PostgreSQL nests them)
    if (ch === '/' && sql[i + 1] === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else i++;
      }
      continue;
    }
    // E'...' escape strings (backslash escapes)
    if ((ch === 'E' || ch === 'e') && sql[i + 1] === "'") {
      const start = i;
      i += 2;
      while (i < n) {
        if (sql[i] === '\\') i += 2;
        else if (sql[i] === "'" && sql[i + 1] === "'") i += 2;
        else if (sql[i] === "'") {
          i++;
          break;
        } else i++;
      }
      tokens.push({ type: 'string', text: sql.slice(start, i), value: '', start, end: i });
      continue;
    }
    // '...' standard strings
    if (ch === "'") {
      const start = i;
      i++;
      while (i < n) {
        if (sql[i] === "'" && sql[i + 1] === "'") i += 2;
        else if (sql[i] === "'") {
          i++;
          break;
        } else i++;
      }
      tokens.push({ type: 'string', text: sql.slice(start, i), value: '', start, end: i });
      continue;
    }
    // "quoted identifier"
    if (ch === '"') {
      const start = i;
      i++;
      let inner = '';
      while (i < n) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          inner += '"';
          i += 2;
        } else if (sql[i] === '"') {
          i++;
          break;
        } else inner += sql[i++];
      }
      tokens.push({ type: 'qident', text: sql.slice(start, i), value: inner, start, end: i });
      continue;
    }
    // $1 positional params / $tag$ dollar-quoted bodies
    if (ch === '$') {
      const start = i;
      const param = /^\$\d+/.exec(sql.slice(i));
      if (param) {
        i += param[0].length;
        tokens.push({ type: 'param', text: param[0], value: param[0], start, end: i });
        continue;
      }
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tag) {
        const close = sql.indexOf(tag[0], i + tag[0].length);
        i = close === -1 ? n : close + tag[0].length;
        tokens.push({ type: 'string', text: sql.slice(start, i), value: '', start, end: i });
        continue;
      }
      i++;
      tokens.push({ type: 'op', text: '$', value: '$', start, end: i });
      continue;
    }
    if (IDENT_START.test(ch)) {
      const start = i;
      while (i < n && IDENT_PART.test(sql[i])) i++;
      const text = sql.slice(start, i);
      tokens.push({ type: 'ident', text, value: text.toLowerCase(), start, end: i });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(sql[i + 1] ?? ''))) {
      const start = i;
      while (i < n && /[0-9.eE]/.test(sql[i])) {
        if ((sql[i] === 'e' || sql[i] === 'E') && /[+-]/.test(sql[i + 1] ?? '')) i++;
        i++;
      }
      tokens.push({ type: 'number', text: sql.slice(start, i), value: sql.slice(start, i), start, end: i });
      continue;
    }
    if ('(),.;[]'.includes(ch)) {
      tokens.push({ type: 'punct', text: ch, value: ch, start: i, end: i + 1 });
      i++;
      continue;
    }
    // operators (group consecutive operator characters, e.g. ::, <=, ||)
    const start = i;
    while (i < n && /[+\-*/<>=~!@#%^&|`?:]/.test(sql[i])) i++;
    if (i === start) i++;
    tokens.push({ type: 'op', text: sql.slice(start, i), value: sql.slice(start, i), start, end: i });
  }
  return tokens;
}

/** Functions whose argument syntax uses FROM without introducing a table. */
const FROM_ARG_FUNCTIONS = new Set(['extract', 'substring', 'trim', 'overlay', 'position']);

/** Keywords that end the current FROM list (at the same nesting level). */
const FROM_LIST_TERMINATORS = new Set([
  'where', 'group', 'having', 'order', 'limit', 'offset', 'window', 'union',
  'intersect', 'except', 'fetch', 'for', 'select', 'returning', 'values',
]);

/** Keywords that may directly follow a table reference — i.e. are NOT an alias. */
const NON_ALIAS_KEYWORDS = new Set([
  ...FROM_LIST_TERMINATORS,
  'join', 'inner', 'left', 'right', 'full', 'cross', 'natural', 'on', 'using',
  'tablesample', 'with', 'as', 'lateral',
]);

const isName = (t: SqlToken | undefined): t is SqlToken => !!t && (t.type === 'ident' || t.type === 'qident');

/** CTE names declared by WITH clauses (`name AS (`, `name (cols) AS (`). */
export function collectCteNames(tokens: SqlToken[]): Set<string> {
  const names = new Set<string>();
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (!isName(t)) continue;
    const prev = tokens[k - 1];
    const introducedByWith =
      prev && prev.type === 'ident' && (prev.value === 'with' || prev.value === 'recursive');
    const introducedByComma = prev && prev.type === 'punct' && prev.value === ',';
    if (!introducedByWith && !introducedByComma) continue;

    let j = k + 1;
    // optional column list: name (a, b) AS (
    if (tokens[j]?.value === '(' && !introducedByComma) {
      let depth = 0;
      for (; j < tokens.length; j++) {
        if (tokens[j].value === '(') depth++;
        else if (tokens[j].value === ')' && --depth === 0) {
          j++;
          break;
        }
      }
    } else if (tokens[j]?.value === '(' && introducedByComma) {
      // `, name (cols) AS (` is also valid inside WITH
      let depth = 0;
      let m = j;
      for (; m < tokens.length; m++) {
        if (tokens[m].value === '(') depth++;
        else if (tokens[m].value === ')' && --depth === 0) {
          m++;
          break;
        }
      }
      if (tokens[m]?.type === 'ident' && tokens[m].value === 'as') j = m;
    }
    if (!(tokens[j]?.type === 'ident' && tokens[j].value === 'as')) continue;
    j++;
    if (tokens[j]?.value === 'not') j++;
    if (tokens[j]?.value === 'materialized') j++;
    if (tokens[j]?.value === '(') names.add(t.value);
  }
  return names;
}

interface Frame {
  inFrom: boolean;
  expectRef: boolean;
  funcName: string | null;
}

/**
 * Every relation/function referenced in FROM/JOIN positions (any depth),
 * including comma-separated FROM items. CTE references are excluded.
 */
export function findTableRefs(sql: string): SqlTableRef[] {
  const tokens = tokenizeSql(sql);
  const ctes = collectCteNames(tokens);
  const refs: SqlTableRef[] = [];
  const stack: Frame[] = [{ inFrom: false, expectRef: false, funcName: null }];
  const top = () => stack[stack.length - 1];
  let onlyStart: number | undefined;

  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    const frame = top();

    if (t.value === '(' && t.type === 'punct') {
      const prev = tokens[k - 1];
      // `FROM (subquery) alias` — the derived table itself is not a relation.
      frame.expectRef = false;
      stack.push({
        inFrom: false,
        expectRef: false,
        funcName: prev && prev.type === 'ident' ? prev.value : null,
      });
      continue;
    }
    if (t.value === ')' && t.type === 'punct') {
      if (stack.length > 1) stack.pop();
      continue;
    }

    if (frame.expectRef) {
      if (t.type === 'ident' && (t.value === 'only' || t.value === 'lateral')) {
        if (t.value === 'only') onlyStart = t.start;
        continue;
      }
      if (isName(t)) {
        let schema: string | undefined;
        let nameTok = t;
        let endIdx = k;
        if (tokens[k + 1]?.value === '.' && isName(tokens[k + 2])) {
          schema = t.value;
          nameTok = tokens[k + 2];
          endIdx = k + 2;
          // three-part names (db.schema.table) are never legitimate here
          if (tokens[k + 3]?.value === '.' && isName(tokens[k + 4])) {
            schema = `${t.value}.${nameTok.value}`;
            nameTok = tokens[k + 4];
            endIdx = k + 4;
          }
        }
        const isFunction = tokens[endIdx + 1]?.value === '(';
        const after = tokens[endIdx + 1];
        const hasAlias =
          !isFunction &&
          !!after &&
          ((after.type === 'ident' && after.value === 'as') ||
            after.type === 'qident' ||
            (after.type === 'ident' && !NON_ALIAS_KEYWORDS.has(after.value)));
        if (schema !== undefined || !ctes.has(nameTok.value)) {
          refs.push({
            schema,
            name: nameTok.value,
            isFunction,
            // `ONLY t` is replaced as a unit, so the span starts at ONLY.
            start: onlyStart ?? t.start,
            end: tokens[endIdx].end,
            hasAlias,
          });
        }
        onlyStart = undefined;
        frame.expectRef = false;
        k = endIdx;
        continue;
      }
      onlyStart = undefined;
      frame.expectRef = false;
    }

    if (t.type !== 'ident' && !(t.type === 'punct' && t.value === ',')) continue;

    if (t.type === 'punct') {
      if (frame.inFrom) frame.expectRef = true;
      continue;
    }

    switch (t.value) {
      case 'from': {
        const prev = tokens[k - 1];
        const isDistinctFrom = prev?.type === 'ident' && prev.value === 'distinct';
        if (isDistinctFrom || (frame.funcName && FROM_ARG_FUNCTIONS.has(frame.funcName))) break;
        frame.inFrom = true;
        frame.expectRef = true;
        break;
      }
      case 'join':
        frame.inFrom = true;
        frame.expectRef = true;
        break;
      case 'table': {
        // `TABLE name` is shorthand for SELECT * FROM name (e.g. inside a CTE).
        frame.expectRef = true;
        break;
      }
      default:
        if (FROM_LIST_TERMINATORS.has(t.value)) {
          frame.inFrom = false;
          frame.expectRef = false;
        }
    }
  }
  return refs;
}
