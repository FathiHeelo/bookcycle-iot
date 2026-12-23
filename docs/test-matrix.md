# Revised team brief T01–T16 — status and remaining live checks

| ID | Scope | Verified evidence | Remaining |
| --- | --- | --- | --- |
| T01 | MQTT readings, ACK & event | Actual Wokwi↔HiveMQ command loopback; actual Node-RED↔local MQTT fixture | Simultaneous Wokwi↔Node-RED live public broker |
| T02 | ThingsBoard live/history | Real Node-RED sent timestamped observations to local HTTP fixture | Actual device dashboard and chart history in account |
| T03 | Normal deposit | Wokwi simulation event; real local Node-RED/SQLite path publishes once | Combined live demo |
| T04 | Normal pickup | Wokwi simulation event; real local path collects once | Combined live demo |
| T05 | Door-open threshold | Firmware local C++ 30-second threshold test | Repeat 30-second threshold live with Node-RED |
| T06 | Return to normal | Firmware C++ alert clear; actual Wokwi lease recovery | Combined live alert clear |
| T07 | No change | Firmware and backend tests | Combined live demo |
| T08 | Invalid sensor / missing door | Firmware sensor tests; backend missing sequence rejects | Inject invalid sensor/limit switch in Wokwi live |
| T09 | Network or service failures | Actual Wokwi lease expiry; actual local Node-RED stopped; backend MQTT/gateway failure logic | Wi-Fi/broker and API failures live |
| T10 | ESP reset / backend restart | Local firmware boot gating and persistent SQLite operation review test | Wokwi reset mid-operation + live reconciliation |
| T11 | Duplicate / stale / lost | Actual Wokwi STALE_LEASE; backend duplicate/gap/ACK-timeout tests | Actual duplicate and lost MQTT injection across full system |
| T12 | Concurrency | Actual two concurrent HTTP pickup requests; one 202, one 409 | Combined Wokwi demo |
| T13 | DB vs sensor mismatch | Backend unit tests require explicit reconciliation | Combined live demo |
| T14 | Monitoring outage & restore | Node-RED real HTTP against local fixture with induced 503 | Actual ThingsBoard service |
| T15 | AI errors / multi-item | API allows reviewed manual draft, no real AI model tested here | Existing AI/PWA team integration |
| T16 | Fresh run by another student | Reproducible setup, tests run in current environment | Each teammate reruns from clean checkout |

Live Wokwi evidence was captured during phase 02. Local integration evidence
uses a simulated firmware protocol client, **not** the live Wokwi page. No
actual ThingsBoard cloud account was accessed or configured, and no physical
hardware or genuine student identities were used. Do not report T01–T16 all
passed until the remaining checks are demonstrated.

Original guidelines: minimum three meaningful test scenarios, normal,
threshold violation, return to normal; actual platform connection and history,
Node-RED, failure detection/behavior, source code, report and 10–15 minute demo.
The team should add screenshots and expected/actual records after the real
combined demonstration.
