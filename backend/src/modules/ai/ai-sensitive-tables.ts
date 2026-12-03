/**
 * Tables the AI assistant must never see or query (auth, access control,
 * audit, secrets, private communication).
 *
 * Used in two places that must stay in step:
 *   • SchemaCatalogService — hides them from the LLM prompt and the SQL
 *     allow-list (application layer);
 *   • migration 1826000000000-AiReaderLeastPrivilege — never GRANTs SELECT on
 *     them to the `erp_ai_reader` role (database layer).
 */
export const AI_SENSITIVE_TABLES: ReadonlySet<string> = new Set([
  'erp_users',
  'user_roles',
  'user_organization_scopes',
  'roles',
  'role_permissions',
  'role_permission_division_scopes',
  'permissions',
  'activity_logs',
  'notifications',
  'notification_recipients',
  'visitor_entries',
  'visitor_locations',
  'locations',
  'migrations',
  'typeorm_metadata',
  // secrets / private communication
  'ai_provider_configs',
  'chat_conversations',
  'chat_messages',
  'chat_participants',
]);

/** Prefix rules (cover future notification_* / chat_* style tables). */
export const AI_SENSITIVE_PREFIXES: readonly string[] = [
  'notification_',
  'schema_migrations',
  'chat_',
  'ai_provider',
];

export function isAiSensitiveTable(tableName: string): boolean {
  const name = tableName.toLowerCase();
  return AI_SENSITIVE_TABLES.has(name) || AI_SENSITIVE_PREFIXES.some((p) => name.startsWith(p));
}
