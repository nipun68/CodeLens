# CodeLens Interview Studio — Phase 4 Proctoring Reference

## Architecture Overview
- **Local Vision (Browser-Only)**: `@mediapipe/tasks-vision` (`FaceDetector` with `blaze_face_short_range.tflite`) is dynamically imported and initialized only when the user explicitly consents to proctored practice mode. WASM (`/mediapipe/wasm/*`) and model (`/mediapipe/blaze_face_short_range.tflite`) assets are self-hosted under `'self'`.
- **No Biometric Profiling or Frame Storage**: Webcam frames are never uploaded, saved, or hashed. No identity recognition, gaze classification, or emotion analysis is performed.
- **No Clipboard or External Tab Inspection**: Editor `paste` monitoring records event occurrence metadata without reading `clipboardData`. Only document visibility, sustained window blur, and fullscreen exits are observed.
- **Non-Punitive Reporting**: `report.monitoringSummary` presents coverage, interruption counts, event timeline, explicit disclaimer, and setup tips separately from `score`, `dimensions`, and `coding`. Proctoring signals never deduct technical marks or terminate interviews.

## Configurable Thresholds (`client/src/utils/interviewProctoring.js`)
| Option | Default | Purpose |
| --- | --- | --- |
| `sampleIntervalMs` | `1200` | Interval between local MediaPipe frame checks |
| `minDetectionConfidence` | `0.55` | Minimum BlazeFace confidence score |
| `faceAbsentThresholdMs` | `5000` | Continuous no-face duration before emitting `face_absent` |
| `multipleFacesThresholdMs` | `2500` | Continuous multi-face duration before emitting `multiple_faces` |
| `tabHiddenThresholdMs` | `1500` | Hidden-tab debounce before emitting `tab_hidden` |
| `blurThresholdMs` | `3500` | Sustained focus loss threshold (ignores quick OS/permission dialogs) |
| `lowLightThresholdLuma` | `38` | Center-frame luma threshold (`0-255`) for `camera_low_light` |
| `lowLightConsecutiveSamples` | `3` | Consecutive dim samples before flagging low light |
| `eventCooldownMs` | `15000` | Minimum cooldown per event type |
| `flushIntervalMs` | `10000` | Metadata batch interval |

Optional frontend build overrides: `VITE_PROCTORING_MODEL_URL`, `VITE_PROCTORING_WASM_PATH`.

## Server Validation & Retention
- `POST /api/interviews/:id/proctoring/events` (rate-limited: 30 req/min/account) requires verified auth, session ownership, active Pro/Pro Max entitlement, `status === 'in_progress'`, and `deadline > now`.
- Metadata is bounded per batch (`<=25` events, `<=120000ms` coverage delta), deduplicated via `clientEventId` and `Idempotency-Key`, capped at `100` timeline entries (`300` seen keys), and automatically expired alongside the parent `InterviewSession` via MongoDB TTL (`expiresAt`).
