# BookCycle IoT — GitHub-ready simulation

A low-cost smart-locker prototype for university resource exchange. One virtual
locker, one item per locker, mock student IDs, no booking/payment/authentication.
The AI/PWA frontend from the teammates is a separate integration; this repo
provides its API adapter and a working local integration console.

**Shared Wokwi project:** https://wokwi.com/projects/484236865525378049

## Repository structure

```
firmware/        ESP32 sketch, Wokwi diagram, local C++ logic tests
node-red/        MQTT routing, dispatch, monitoring flows and readable function sources
backend/         Node.js + SQLite API and state policy
thingsboard/     Device, telemetry, and dashboard setup guide
pwa/             Portable adapter and local integration console
tests/           Backend and real local MQTT/Node-RED integration tests
evidence/        Actual Wokwi logs and local automated test results
docs/            Phase-by-phase guides, test matrix, contribution template
scripts/         Reproducible Node-RED flow generation
.github/         CI checks
```

```mermaid
flowchart LR
  W[ESP32 / Wokwi] <-->|MQTT| M[Demo broker]
  M <-->|Publish / subscribe| N[Node-RED]
  N <-->|HTTP JSON| B[Node.js API]
  B <--> D[(SQLite)]
  N -->|HTTP telemetry| T[ThingsBoard]
  P[PWA / integration console] <-->|REST| B
  A[Existing AI draft recognition] --> P
```

Backend owns the item and operation states; ESP32 verifies the door and sensor
sequence, Node-RED forwards messages, and ThingsBoard only monitors.
The revised team brief specifies SQLite as the authoritative store, so this
version does not simultaneously publish listings through Firebase.

## Quick start (Node.js 24 recommended)

Install Node.js 24 (minimum 22.13), then from the repository root:

```sh
npm ci
npm run backend
```

In a second terminal:

```sh
npm run node-red
```

API: http://127.0.0.1:3001/health
Node-RED editor: http://127.0.0.1:1880/red/
Local integration console: http://127.0.0.1:3001/demo/

Start or restart the shared Wokwi simulation. **Do not type `demo on` while
Node-RED is connected.** Restarting the simulation disables the test controller.
Wait for the console status HEALTHY before requesting an operation.

The demo uses the public HiveMQ broker matching the existing firmware. Use it
only with synthetic IDs and readings. Its commands are not authenticated;
there is no real lock or actual student data. Do not expose the loopback API
or broker port to the internet. For real deployment, redesign authentication,
TLS/ACLs, persistent event delivery, and independently verified latch safety.

If the browser simulates much slower than wall-clock time, the backend may
legitimately declare the device stale. For *a classroom simulation only*, set
`HEARTBEAT_TIMEOUT_MS=45000` in the backend terminal and note the adjustment
in your demo report. The default is 15 seconds; firmware uses 5-second heartbeat
and 15-second lease expiry in simulation time.

## Local console scenario

1. Select Student 01, enter Calculus, create draft.
2. Use QR value L01 and request deposit. Wait for DEPOSIT_STARTED in the console/Wokwi.
3. In Wokwi, open the virtual door (switch right), set distance 8 cm, close it.
4. Wait for the actual backend-confirmed published listing.
5. Select Student 02, request pickup, wait for PICKUP_STARTED.
6. Open, set 35 cm, close, and wait for collection.
7. No real authentication, reservations, or AI model are invented here. The
   actual PWA can call the same API through pwa/adapter.mjs.

## Tests

```sh
npm test
npm run test:integration
g++ -std=c++17 -Wall -Wextra -pedantic firmware/tests/locker_logic_test.cpp -o locker-test
./locker-test
```

The integration test runs a real local MQTT broker, actual Node-RED runtime,
real SQLite and HTTP endpoints, a simulated firmware client, and a local
ThingsBoard HTTP test fixture. It is **not** the live cloud ThingsBoard service
or a simultaneous Wokwi-to-local-flow test. The earlier saved Wokwi project was
tested against HiveMQ, but direct DNS to the public broker was unavailable
from this testing environment. The final live demo still needs the team's
network and ThingsBoard device credentials. See docs/test-matrix.md.

## Collaboration

Import the phase ZIPs in numerical order into the same repository. Each is a
logical change set, not a forged Git history. Alternatively use the combined
repository and split genuine follow-up work into branches and pull requests.
Both students should run the same Wokwi project, review changes and record
their actual individual contributions. See docs/contributions.md.
