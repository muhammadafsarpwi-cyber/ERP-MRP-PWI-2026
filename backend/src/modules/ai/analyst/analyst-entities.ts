import type { DataSource } from 'typeorm';
import type { Reading } from './analyst-intent';
import { TOOL_SLOTS } from './analyst-intent';
import type { Slots, ToolName } from './analyst.types';

type Kind = 'customer' | 'supplier' | 'item' | 'warehouse';
interface Entry { name: string; text: string }
export interface Catalog { customer: Entry[]; supplier: Entry[]; item: Entry[]; warehouse: Entry[]; machines: Array<{ code: string; department: string | null }> }

/** Names only, used to understand the question. What the answer may show is decided by the tools. */
export async function loadCatalog(db: Pick<DataSource, 'query'>, companyId: string): Promise<Catalog> {
  const [row] = await db.query(`SELECT
    (SELECT json_agg(json_build_array(customer_code, company_name)) FROM erp_sales.customers WHERE company_id = $1) AS customer,
    (SELECT json_agg(json_build_array(supplier_code, name)) FROM public.suppliers WHERE company_id = $1) AS supplier,
    (SELECT json_agg(json_build_array(item_code, name)) FROM public.items WHERE company_id = $1 AND is_active) AS item,
    (SELECT json_agg(json_build_array(warehouse_code, name)) FROM public.warehouses WHERE company_id = $1) AS warehouse,
    (SELECT json_agg(json_build_array(m.machine_code, d.name)) FROM public.machines m LEFT JOIN public.departments d ON d.id = m.department_id
      WHERE m.company_id = $1 AND m.is_active AND m.machine_code IS NOT NULL) AS machine`, [companyId]);
  const entries = (list: Array<[string | null, string | null]> | null): Entry[] =>
    (list ?? []).filter(([, name]) => name).map(([code, name]) => ({ name: name!.trim(), text: ` ${code ?? ''} ${name} `.toLowerCase() }));
  return {
    customer: entries(row.customer), supplier: entries(row.supplier), item: entries(row.item), warehouse: entries(row.warehouse),
    machines: (row.machine ?? []).map(([code, department]: [string, string | null]) => ({ code: code.trim().toUpperCase(), department })),
  };
}

/** `sp 5`, `SP-05` and `sp05` are all machine SP-05; "machine 5" needs the department to be clear. */
export function findMachines(question: string, catalog: Catalog): Array<{ code: string; words: string }> {
  let text = question.toUpperCase();
  const found: Array<{ code: string; words: string; at: number }> = [];
  for (const { code } of [...catalog.machines].sort((a, b) => b.code.length - a.code.length)) {
    const parts = /^([A-Z/]+)[\s-]*0*(\d+)$/.exec(code);
    if (!parts) continue;
    const hit = new RegExp(`(?<![\\w-])${parts[1].replace('/', '\\/')}[\\s-]?0*${parts[2]}(?![\\w]|-\\d)`).exec(text);
    if (!hit) continue;
    found.push({ code, words: hit[0].toLowerCase(), at: hit.index });
    text = text.slice(0, hit.index) + ' '.repeat(hit[0].length) + text.slice(hit.index + hit[0].length);
  }
  if (found.length) return found.sort((a, b) => a.at - b.at).slice(0, 3);
  const bare = /\bMACHINE\s*(?:NO\.?|NUMBER|#)?\s*0*(\d{1,3})\b/.exec(text);
  if (!bare) return [];
  const same = catalog.machines.filter((m) => new RegExp(`(?<!\\d)0*${bare[1]}$`).test(m.code));
  const inDepartment = same.filter((m) => m.department && text.includes(m.department.toUpperCase().split(' ')[0]));
  const only = inDepartment.length === 1 ? inDepartment[0] : same.length === 1 ? same[0] : null;
  return only ? [{ code: only.code, words: bare[0].toLowerCase() }] : [];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Longer questions hold prose, not names; the words after these are left alone. */
const MAX_WORDS = 16;
/** Which names hold a word, per catalog. Each word is looked up once, however long the conversation is. */
const lookups = new WeakMap<Catalog, Map<string, Map<Entry, string>>>();
function namesWith(word: string, kind: Kind, catalog: Catalog): Map<Entry, string> {
  let known = lookups.get(catalog);
  if (!known) lookups.set(catalog, (known = new Map()));
  const key = `${kind}|${word}`;
  let names = known.get(key);
  if (!names) {
    names = new Map();
    const forms = [...new Set([word, word.replace(/(?:'s|s)$/, '')])].filter((w) => w.length > 1).map((w) => ({ w, re: new RegExp(`(?<![\\p{L}\\p{N}])${escape(w)}`, 'u') }));
    for (const entry of catalog[kind]) {
      const form = forms.find(({ re }) => re.test(entry.text));
      if (form) names.set(entry, form.w);
    }
    if (known.size > 2000) known.clear();
    known.set(key, names);
  }
  return names;
}

const KIND_TOOL: Record<Kind, ToolName> = { customer: 'sales_orders', supplier: 'purchase_orders', item: 'stock_levels', warehouse: 'stock_levels' };
const ORDER: Kind[] = ['customer', 'supplier', 'item', 'warehouse'];

/**
 * Looks the unexplained words up in the names the ERP holds. The longest run of
 * words that one name contains wins, and the tool in hand decides which kinds count first.
 */
export function resolveEntities(reading: Reading, question: string, catalog: Catalog, current?: ToolName): { slots: Slots; tool?: ToolName; unmatched: string[]; machines: string[] } {
  const slots: Slots = {};
  let words = reading.leftover.slice(0, MAX_WORDS).map((w) => w.slice(0, 60));
  const machines = findMachines(question, catalog);
  for (const machine of machines) {
    slots.machine ??= machine.code.replace(/ /g, '');
    const parts = machine.words.split(/\s+/);
    words = words.filter((w) => w !== machine.words && !parts.includes(w));
  }
  const tool = reading.tools[0] ?? current;
  const usable = tool ? ORDER.filter((k) => TOOL_SLOTS[tool].includes(k)) : ORDER;
  const search = (kinds: Kind[]) => {
    for (let size = Math.min(words.length, 6); size > 0; size--) {
      for (let at = 0; at + size <= words.length; at++) {
        const run = words.slice(at, at + size);
        // A lone short word matches too many names to mean one of them.
        if (size === 1 && run[0].length < 3) continue;
        for (const kind of kinds) {
          const found = run.map((w) => namesWith(w, kind, catalog));
          const hits = [...found[0].keys()].filter((entry) => found.every((names) => names.has(entry))).map((entry) => ({ entry, as: found.map((names) => names.get(entry)!) }));
          if (hits.length) return { kind, run, value: hits.length === 1 && kind !== 'item' ? hits[0].entry.name : hits[0].as.join(' ') };
        }
      }
    }
    return null;
  };
  let next: ToolName | undefined;
  let hit = words.length ? search(usable) : null;
  // "Masood Engineering" after a production answer is about the customer, not about production.
  if (!hit && words.length && (!reading.tools.length || reading.weak)) {
    hit = search(ORDER);
    // Inside a conversation a stray word must not change the subject; only a full, clear name does.
    if (hit && current && !reading.tools.length && (hit.run.length < words.length || hit.run.join('').length < 4)) hit = null;
    if (hit) next = KIND_TOOL[hit.kind];
  } else if (hit && !tool) next = KIND_TOOL[hit.kind];
  if (hit) {
    slots[hit.kind] = hit.value;
    words = words.filter((w) => !hit!.run.includes(w));
  }
  if (!tool && !next && slots.machine) next = 'production_summary';
  return { slots, tool: next, unmatched: words, machines: machines.map((m) => m.code.replace(/ /g, '')) };
}
