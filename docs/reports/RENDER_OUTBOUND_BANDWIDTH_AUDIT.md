# Render outbound bandwidth audit

The reported 7.61 GB is a service-initiated total. This source review covers revision `dcb0754`. The deployed revision, billing period, instance count, environment flags and destination byte counters were unavailable. The table identifies possible traffic, not measured contributions. No production queries were executed.

[Render's bandwidth guide](https://render.com/docs/outbound-bandwidth) separates public HTTP responses from connections initiated by a service. For an external PostgreSQL server, count SQL, bound values, connection setup and other bytes **sent** by the app. Result rows arriving at the app are inbound. A large result can increase browser response traffic without explaining the service-initiated total. Check which service owns the graph, since a Render database sending results outside Render is a different case.

Express compression is already mounted before routes in `backend/src/main.ts` on the Nest server and the development gateway (1,024-byte threshold). It negotiates compression for eligible HTTP responses. It does not compress PostgreSQL traffic, SMTP or outbound fetch bodies. No additional middleware is needed.

## Follow-up optimizations

The inventory below describes the original snapshot. The follow-up addresses the reported average of roughly 1.4 GB/day. [Supabase's egress guide](https://supabase.com/docs/guides/platform/manage-your-usage/egress) places responses through Supavisor under Shared Pooler Egress. Compare that category with Render service-initiated bytes over the same dates. They measure different directions and can include unrelated services.

| Change | Expected reduction for that operation |
| --- | --- |
| Cache the missing `/store/issues` list alias for 30 seconds | Five identical eligible reads by the same user on one instance within the TTL require one list load instead of five, saving 80% of those list executions. Guards still run. |
| Reuse production downtime lines in Daily Production Entry analytics | Up to 40 detail calls avoided per uncached batch. Legacy responses missing the field retain bounded fallback. |
| Filter posted machine issues by business date in PostgreSQL | Only issues in the selected range need line, inventory and previous-issue enrichment. For example, 4,900 historical issues and 240 in range would take one 500-row page instead of ten. |
| Re-arm dry-run reporting daily at 03:00 server time | About 23 fewer sweeps per full day per continuously running dry-run process. Live purge keeps its previous schedule. |
| Share the one-minute settings refresh guard | Avoid a second batch when a scheduled tick immediately follows a focus refresh. |

The existing 30-second production and machine caches and 60-second item cache now use user-scoped keys on all four lists, plus company, division scope and query. Related successful mutations invalidate tagged entries and detach stale in-flight reads. Manual refresh bypasses the matching key. The process-local cache holds at most 500 entries and 32 MiB of serialized payloads. Larger individual responses still work without retention. Other instances and external writes rely on TTL expiry.

These examples are not measured daily savings. Compare equal workload windows after deployment using Render's traffic breakdown, Supabase's egress categories and the existing `X-Cache` response headers (`MISS`, `HIT`, `COALESCED`). For a given meter, the daily saving is its baseline minus its post-change daily average. If the affected work represents 25% of a 1.4 GB/day meter and its bytes fall 60%, that would save 0.21 GB/day. Neither assumption has been measured.

## Backend connections and recurring work at the original snapshot

Paths below are relative to `backend/src`. Intervals are per running process. No Nest cron decorators were found.

| Destination or job | Trigger and volume driver | Source |
| --- | --- | --- |
| PostgreSQL via TypeORM | Startup TCP reachability probe, module initialization, requests and jobs. Pool defaults to 10 maximum connections, 30 s idle timeout and TCP keepalive. External DB traffic scales with SQL bytes, parameters and reconnects. Large writes include chat attachment data URLs. | `app.module.ts`, `config/database.config.ts`, `modules/team-chat/team-chat.service.ts` |
| Store replenishment → PostgreSQL | First check for regularly spaced spikes. Scheduled only with `ENABLE_IDLE_POLLING=true`, every 30 min by default (`REPLENISHMENT_POLL_MS`). Each company, store and active store item can trigger balance, request, requisition, purchase order, receipt and settings queries plus saves. Can create material requests. | `modules/store/services/replenishment-processor.service.ts` and `replenishment.service.ts` (`checkStoreItem`, `computePipeline`) |
| Recycle bin → PostgreSQL | Timer arms even in dry-run mode. First sweep at the next 03:00 **server local time**, then hourly after that sweep finishes, despite daily log wording. Scans expiry by table. Live deletion requires `RECYCLE_BIN_AUTO_PURGE=true`. | `modules/recycle-bin/services/recycle-bin-purge.service.ts` (`scheduleNext`, `runSweep`) |
| Notification queue → PostgreSQL | At startup and on queue wakeup, up to 20 deliveries per pass. Optional polling only with `ENABLE_IDLE_POLLING=true`, default 15 min (`NOTIFICATION_POLL_MS`). | `modules/notification/notification-delivery-processor.service.ts` |
| SMTP server and Meta Graph API | Email over TCP/TLS and WhatsApp HTTPS requests on delivery or manual connection test. Volume follows messages and attempts. | `modules/notification/providers/smtp-email.provider.ts`, delivery processor and `communication-setting.controller.ts` |
| Supabase Auth | Login, refresh, recovery, user and admin operations. JWT verification can run locally. Remote verification caches successful results up to 60 s per token. | `modules/auth/services/supabase-auth.service.ts` |
| Status probes | `/api/v1/status` issues a DB check and configured Supabase Auth health request. The lightweight health routes do not perform that pair of probes. | `app.controller.ts`, `app.service.ts` |
| AI database and model APIs | Separate lazy read-only PostgreSQL pool. Gemini, OpenRouter, OpenAI, Anthropic or configured compatible endpoint on AI requests. Check prompt/context sizes, retries and provider fallback. A local endpoint alone does not incur public egress. | `modules/ai/services/read-only-datasource.service.ts`, `universal-llm.service.ts`, `gemini-client.service.ts` |
| Voice transcription | Audio sent to OpenAI or Gemini when used. Base64 audio can add roughly one third to binary size. | `modules/ai/services/whisper-stt.service.ts` |
| HTTPS gateway → hosted ERP | Forwards requests only when outside production and the direct database probe fails. Check `NODE_ENV` and gateway startup logs if unexpected. | `main.ts` |

## Browser activity that can indirectly increase SQL traffic

Paths below are relative to `frontend/src`. Requested limits are upper bounds requested by clients, not observed row counts. Caches can reduce actual work.

| Path | Behavior |
| --- | --- |
| `utils/settingsSync.ts` | Company, WhatsApp, business and theme settings at startup, when focus returns after at least 60 seconds, and every 10 minutes while visible. |
| `services/lookupsCache.ts` | Parallel master lookups on prefetch, including up to 1,000 items. Item directory, employee, production target and maintenance list paths also contain requests with 10,000-row limits. |
| `pages/production/entries/analyticsData.ts` | Up to 5,000 entries requested for analysis. The register's Downtime Analytics can request up to 40 uncached details per effect, four concurrently. The list already hydrates downtime in a batch. Compare field shapes before reusing those rows. |
| `components/productionDashboard/model.ts` and `machineData.ts` | Dashboard pages through entries (2,000 per request) and machines (100). Machine lookups page through jobs (100) and posted store issues (500). The latter fetches across dates before filtering. Large ID lists generate outgoing SQL parameters in `production-entry.service.ts`. |
| UI clocks, voice timers and `components/layout/VerticalStatusRail.tsx` | The 800 ms status check reads local unsaved state. Time displays and recording timers do not themselves poll the backend. Chat and WhatsApp interval constants alone do not schedule network requests. |

## Attribution checklist

1. Align the service's Render Metrics graph with the deployed commit and log timestamps. Before `0d201206`, notifications polled every 15 s and replenishment every 5 min. Check actual processor startup logs, overrides, restarts and replicas before applying current defaults.
2. Compare quiet hours with active shifts. Match hourly sweeps and replenishment row counts to spikes. Verify whether the configured database endpoint uses public networking. Compare existing statement call counts and query sizes, especially repeated per-item SQL. Database result sizes alone cannot determine outgoing bytes.
3. Compare spikes with attachment uploads, imports, AI audio, message delivery and report requests. If existing telemetry is insufficient, collect aggregate bytes sent per destination and interval in a separately reviewed deployment. Exclude SQL values, headers, credentials, audio and message content.
4. Prioritize batching replenishment reads or reusing list downtime data only if measurements justify it. Changing schedules, disabling delivery, or enabling live purge would change application behavior. This audit makes none of those changes.
