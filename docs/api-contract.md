# API contract for the existing React PWA / AI teammates
Base: http://localhost:3001. Simulator only, mock IDs student-01, student-02,
student-03. The trusted decision is backend/SQLite, not the UI or AI.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /health | Backend health |
| GET | /api/lockers/L01 | Physical snapshot, availability, online/recovery |
| GET | /api/listings | Published listings with computed availability |
| POST | /api/drafts | Create reviewed one-item draft |
| POST | /api/operations | Request deposit/pickup |
| GET | /api/operations/:id | Track pending/active/complete/review |
| GET | /api/logs | Technical operation logs |
| POST | /api/review | Explicit reviewed snapshot reconciliation |

Draft body:
```json
{"userId":"student-01","title":"Calculus","category":"Book","description":"Reviewed AI or manual draft"}
```
Operation body:
```json
{"requestId":"NEW-UNIQUE-ID","userId":"student-01","action":"DEPOSIT","listingId":"DRAFT-ID-FROM-RESPONSE"}
```
For pickup set action PICKUP and use the existing published listing ID.
The QR identifies L01, not a student's identity or authorization. The adapter
checks the supported QR string. 202 means accepted for processing, not success.
409 means busy/unavailable or a conflict. Keep the same requestId for a
deliberate client retry of the same logical request; never auto-retry the
device unlock or intentionally create a new request to bypass review.

Operation statuses: QUEUED, DISPATCHED, ACTIVE, COMPLETED, NO_CHANGE, REVIEW,
REVIEW_CONFIRMED, REVIEW_NO_CHANGE. List only PUBLISHED records; use returned
available flag, not locally guessed presence. After a response, poll the
operation/status and listings approximately every 1–2 seconds. Disable access
when status is stale, disconnected or under review. Do not publish listings
from the PWA or AI before backend confirmation.

Mock manual review (only after an actual virtual inspection):
```json
{"userId":"student-02","confirmedPresence":"PRESENT","note":"Verified the simulated deposited book"}
```
Admin authentication is intentionally absent in this local educational demo.
The backend checks a fresh closed valid snapshot. A review can explicitly
resolve an interrupted known operation; unexplained inventory mismatch without
a pending operation requires physical reconciliation before sync.

AI integration: recognition service returns proposed title, description, category,
and a review flag. Human can edit the draft or use manual entry on error/429/invalid
JSON/multi-item. No AI credentials are needed in this repository. The existing
teammate's AI recognition is not duplicated. See pwa/adapter.mjs for the frontend
wrapper (available phase 05).
