# AI Usage, Shared Quotas & Centralized Entitlements

All plan pricing, shared AI allowances, and feature gates are defined centrally in [`server/config/plans.js`](../server/config/plans.js) and enforced on the server by [`server/services/aiQuotaService.js`](../server/services/aiQuotaService.js) and [`server/services/entitlementService.js`](../server/services/entitlementService.js).

## Entitlement Capabilities

`entitlementService` and `aiQuotaService` answer for every authenticated request:
- `isActive`: whether a paid subscription is currently active (including active `cancelAtPeriodEnd` or `grace_period`).
- `plan` / `planId`: `'free'`, `'pro_monthly'`, `'pro_yearly'` (plus server-side `'pro_max'` quota tier support when assigned).
- `isExpired`, `isPending`, `isCancelled`, `isRefunded`.
- `aiQuota.shared` (mirrored on `aiQuota.mentor` and `aiQuota.xyz`): shared interaction quota across both XYZ Help Bot and CodeLens AI Mentor (`{ shared: true, limit, period, periodKey, used, reserved, remaining, exhausted, resetAt }`).
- `features`: `{ analysesPerDay, maxSnippets, maxCustomTopics, customTopics, visualizers, advancedVisualizers, advancedTracing, aiChatBasic, aiMentor, aiMentorAdvanced, careerGoalMode, companyGoalMode, learningAnalytics, interviewPrepAdvanced }`.

## Plan Matrix (Configurable via Environment Variables)

| Capability | Free (`free`) | Pro (`pro_monthly` / `pro_yearly`) | Pro Max (`pro_max` tier quota) |
| --- | --- | --- | --- |
| Shared AI Quota (XYZ + AI Mentor) | `AI_FREE_QUOTA` (default `2`) per `AI_FREE_PERIOD` (`monthly`) | `AI_PRO_QUOTA` (default `200`) per `AI_PRO_PERIOD` (`monthly`) | `AI_PRO_MAX_QUOTA` (default `1000`) per `AI_PRO_MAX_PERIOD` (`monthly`) |
| Static Code Reviews | `FREE_ANALYSES_PER_DAY` (default `10`) | `PRO_ANALYSES_PER_DAY` (default `100`) | Server-configurable |
| Saved Snippets | `FREE_MAX_SNIPPETS` (default `5`) | `PRO_MAX_SNIPPETS` (default `500`) | Server-configurable |
| Interactive DS Visualizers | `array` (1 basic visualizer) | `array`, `stack`, `queue`, `linked_list`, `heap`, `tree`, `graph` | Full visualizers |
| Custom Learning Topics | Disabled | Up to `PRO_MAX_TOPICS` (default `30`) | Full custom topics |
| AI Mentor Advanced Modes | Blocked (`403 PRO_FEATURE_REQUIRED`) | `weak_topics`, `interview_prep` unlocked | `weak_topics`, `interview_prep` unlocked |

Note: Billing checkout SKUs currently sell `Free` and `Pro` (`pro_monthly`, `pro_yearly`). `Pro Max` quota configuration (`AI_PRO_MAX_QUOTA` / `AI_PRO_MAX_PERIOD`) is separated server-side without inventing unverified checkout prices.

## Atomic Concurrency, Shared Pool & Failure Rollback

1. Both `POST /api/ai/xyz/chat` and `POST /api/ai/mentor/chat` reserve 1 slot in the **same shared bucket** (`assistantType: 'shared'`, `{ accountId, assistantType: 'shared', periodKey }`) via `reserveSharedAiQuotaSlot()`.
2. MongoDB uses an atomic `$expr` conditional `findOneAndUpdate` (and local mode uses a per-account mutex on `aiusage:<accountId>:shared`), preventing parallel bursts across XYZ and Mentor from exceeding the plan limit.
3. Optional `Idempotency-Key` / `clientRequestId` prevents duplicate charging on client retries.
4. If Azure AI Foundry fails or times out, `finalizeSharedAiQuotaSlot(..., { success: false })` rolls back `reservedCount` so failed calls do not consume quota (unless `AI_COUNT_FAILED_USAGE=true`).
