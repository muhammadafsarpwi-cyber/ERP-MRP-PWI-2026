export const BARCODE_SCAN_PATH = '/barcode-management/scan';

export interface BarcodeInput {
  entityType?: string;
  code: string;
}

/** Use the registered scanner route. Keep local development on its own port. */
export function buildEntityQrUrl(entityType: string, codeOrId: string | number): string {
  const url = new URL(BARCODE_SCAN_PATH, window.location.origin);
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    url.protocol = 'https:';
  }
  const type = entityType.trim().toUpperCase();
  const code = String(codeOrId).trim();
  if (!type || !code) throw new Error('An entity type and barcode are required.');
  url.searchParams.set('type', type);
  url.searchParams.set('code', code);
  return url.href;
}

/** Extract data only. Never navigate to an origin supplied by a scanned label. */
export function parseBarcodeInput(value: string): BarcodeInput | null {
  const input = value.trim().replace(/^['"]+|['"]+$/g, '').trim();
  if (!input) return null;
  const absolute = /^https?:\/\//i.test(input);
  if (!absolute && !input.startsWith('/') && !input.startsWith('?')) return { code: input };
  try {
    const url = new URL(input, 'https://localhost');
    const params = url.searchParams;
    const machine = url.pathname.match(/^\/(?:production\/)?machines\/([^/]+)\/?$/i);
    const code = ['code', 'barcode', 'gatePass', 'entityId', 'id']
      .map(key => params.get(key)?.trim()).find(Boolean);
    if (code) {
      const entityType = params.get('type')?.trim().toUpperCase() || (params.has('gatePass') ? 'GATE_PASS' : undefined);
      return { entityType, code };
    }
    if (machine) return { entityType: 'MACHINE', code: decodeURIComponent(machine[1]) };
    if (absolute || /^\/barcode(?:-management)?\/scan\/?$/i.test(url.pathname)) return null;
    return { code: input };
  } catch {
    return null;
  }
}
