import apiService from '../services/api';
import {
  WHATSAPP_TEMPLATE_REGISTRY,
  readWhatsAppSettings,
  saveWhatsAppSettings,
  type StoredWhatsAppSettings,
} from './whatsappTemplateRenderer';

/**
 * Company-wide WhatsApp settings stored in PostgreSQL (`system_settings`).
 *
 * The server keeps only templates that differ from the built-in defaults, so
 * improved default wording still reaches every template nobody customised.
 */

export interface ServerWhatsAppSettings {
  companyId: string;
  countryCode: string;
  templates: Record<string, string>;
  updatedAt: string | null;
  updatedBy: string | null;
}

const DEFAULTS_BY_KEY = new Map(WHATSAPP_TEMPLATE_REGISTRY.map((d) => [d.key as string, d.defaultTemplate]));

/** Only the templates whose text differs from the default (blank = use default). */
export function customTemplatesOnly(templates: Record<string, string | undefined> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(templates || {})) {
    if (typeof value !== 'string' || !value.trim()) continue;
    if (DEFAULTS_BY_KEY.has(key) && DEFAULTS_BY_KEY.get(key) === value) continue;
    out[key] = value;
  }
  return out;
}

/** Copies the server document into the local cache every WhatsApp export reads. */
export function applyServerWhatsAppSettings(server: ServerWhatsAppSettings): void {
  saveWhatsAppSettings({
    countryCode: server.countryCode || '92',
    templates: server.templates || {},
  });
}

/** Templates customised in this browser before Settings moved to the database. */
export function localOnlyCustomTemplates(): StoredWhatsAppSettings | null {
  const local = readWhatsAppSettings();
  const custom = customTemplatesOnly(local.templates as Record<string, string>);
  const countryChanged = !!local.countryCode && local.countryCode !== '92';
  if (!Object.keys(custom).length && !countryChanged) return null;
  return { countryCode: local.countryCode || '92', templates: custom };
}

export async function fetchWhatsAppSettings(): Promise<ServerWhatsAppSettings> {
  const res = await apiService.get<{ success: boolean; data: ServerWhatsAppSettings }>('/settings/whatsapp', undefined, {
    silent: true,
  });
  return res.data;
}

/**
 * Pulls the company-wide settings into the local cache. While the company has
 * never saved WhatsApp settings (`updatedAt` is null) an existing browser copy
 * is left untouched, so earlier customisations are not lost before an
 * Administrator saves them for everyone.
 */
export async function syncWhatsAppSettingsFromServer(): Promise<ServerWhatsAppSettings | null> {
  try {
    const server = await fetchWhatsAppSettings();
    if (server.updatedAt || !localOnlyCustomTemplates()) {
      applyServerWhatsAppSettings(server);
    }
    return server;
  } catch {
    return null;
  }
}

/** Saves for every user and device. Throws with the server's message on failure. */
export async function saveWhatsAppSettingsToServer(input: {
  countryCode: string;
  templates: Record<string, string | undefined>;
}): Promise<ServerWhatsAppSettings> {
  const res = await apiService.put<{ success: boolean; data: ServerWhatsAppSettings }>('/settings/whatsapp', {
    countryCode: String(input.countryCode || '').replace(/[^\d]/g, ''),
    templates: customTemplatesOnly(input.templates),
  });
  applyServerWhatsAppSettings(res.data);
  return res.data;
}
