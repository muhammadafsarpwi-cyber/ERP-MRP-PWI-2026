// The form uses canonical labels. Only genuine company lookup IDs go to the API.
const options = [
  ['Material Shortage', 'Material Shortage'],
  ['Bobbin Not Available', 'Bobbin not available'],
  ['Setup / Die & Machine Setting', 'Setup / Changeover'],
  ['Manpower / Operator Shortage', 'Manpower Unavailable'],
  ['No Order / Waiting', 'No Order / Waiting'],
  ['Power Outage / Load Shedding', 'Power Failure'],
  ['Electrical Maintenance', 'Electric Maintenance'],
  ['Mechanical Maintenance', 'Machine Maintenance'],
  ['Monday Cleaning & Startup', 'Monday Cleaning & Startup'],
  ['Other', 'Other'],
] as const;
export const reasons = options.map(([label]) => label);
type Reason = typeof reasons[number];

export function classifyReason(value: string, notes = '', parent = ''): Reason {
  const raw = value.trim();
  const exact = reasons.find(r => r.toLowerCase() === raw.toLowerCase());
  if (exact) return exact;

  function match(text: string) {
    // Rejection and audit annotations are not downtime explanations.
    const s = text.split(/rejection remarks:|\[original reason/i)[0];
    if (/\bbobbin (jammed|loose)|roller jerking|coiler issue|oil leak|mc noising|chillar not working/i.test(s)) return reasons[7];
    if (/\bbna\b|bobbins?/i.test(s)) return reasons[1];
    if (/power (?:off|failure|cut|outage)|load\s*shedding|k[\s-]*electric|no light|electric(?:ity)? (?:off|not available|failure)/i.test(s)) return reasons[5];
    if (/electri(?:cal|c)|sensor problem|panel (?:fault|repair)|wiring/i.test(s)) return reasons[6];
    if (/material (?:access|short|not available)|access material|\bmna\b|pvc dana|raw material fault|no material/i.test(s)) return reasons[0];
    if (/sett?ing|setter|set[ -]?up|change[ -]?over|part change|die (?:change|installed|wear)|new die|tapper set/i.test(s)) return reasons[2];
    if (/\bona\b|man[ -]?power|operator|labor shortage|labour shortage|half day/i.test(s)) return reasons[3];
    if (/no order|waiting|order completed|not a requirement/i.test(s)) return reasons[4];
    if (/mechanical|maintenan|meintenan|\bu\/m\b|gear key|shaft broken|chiller.*maint|chiller.*meantain/i.test(s)) return reasons[7];
    if (/\bena\b/i.test(s)) return reasons[5];
    return undefined;
  }
  if (/^ena$/i.test(raw)) {
    // An explicit power interruption takes precedence over a second event on the same shift.
    return match(notes) || (/electric(?:ity)? not available/i.test(parent) ? reasons[5] : match(parent)) || reasons[5];
  }
  return match(raw) || match(notes) || (!raw || /^other$/i.test(raw) ? match(parent) : undefined) || 'Other';
}

type Lookup = { id: string; name: string };
// Keep legacy lookup aliases out of the menu while retaining their company IDs.
export function builtInReason(value: string) {
  const key = value.trim().toLowerCase();
  return options.find(pair => pair.some(name => name.toLowerCase() === key))?.[0];
}

export function reasonFields(selected: string, lookups: Lookup[]) {
  const lookup = lookups.find(r => r.id === selected || r.name.trim() === selected);
  const name = lookup?.name.trim() ?? selected;
  const label = builtInReason(name) ?? (lookup ? name : classifyReason(name));
  const match = lookup ?? lookups.find(r => builtInReason(r.name) === label);
  return { downtimeReasonId: match?.id ?? null, downtimeReason: label };
}

export function savedReason(row: {
  downtimeReasonText?: string | null;
  downtimeReason?: { name?: string } | string | null;
  downtimeReasonId?: string | null;
  remarks?: string | null;
}) {
  const text = row.downtimeReasonText?.trim() ||
    (typeof row.downtimeReason === 'string' ? row.downtimeReason : row.downtimeReason?.name);
  if (!text) return row.downtimeReasonId || undefined;
  return builtInReason(text) ?? (row.downtimeReasonId ? text.trim() : classifyReason(text, row.remarks ?? ''));
}
