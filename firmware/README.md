# BookCycle IoT — Wokwi MQTT demonstration

Saved project: https://wokwi.com/projects/484236865525378049

**Simulation only.** The public broker is shared, unencrypted, and unauthenticated.
Use only synthetic data. Never connect a physical lock or publish student data,
keys, tokens, or production credentials with this configuration.

## Source map

- sketch.ino: debounced switch and ultrasonic measurements, simulated outputs,
  heartbeat, application message handling, and opt-in test controller.
- LockerLogic.h: independent state machine, timeout, sensor faults and recovery.
- MqttLink.h: Wi-Fi and MQTT transport in a separate FreeRTOS task.
- diagram.json: virtual ESP32 smart locker circuit.
- libraries.txt: ESP32Servo, PubSubClient and ArduinoJson.
- tests/locker_logic_test.cpp: automated, desktop C++ logic tests.
- ../evidence/wokwi-mqtt-live.log: selected actual browser Serial Monitor output.

## Try the virtual locker

1. Open the saved project and start (or resume) the simulation. Wait for
   MQTT_CONNECTED. It starts unsynchronized and rejects new operations.
2. Without Node-RED, send `demo on` in Serial Monitor and wait for
   RECOVERY_COMPLETE. The opt-in mock controller publishes commands through
   the MQTT broker and receives those commands from the subscription.
3. Blue button: request one simulated access. Wait for ACK ACCEPTED and
   DEPOSIT_STARTED or PICKUP_STARTED before moving the door switch.
4. Slide switch right = open; left = closed. HC-SR04 sensor slider:
   8 cm = present, 35 cm = empty. Change the distance while open.
5. Close the door. Wait for DEPOSIT_CONFIRMED or PICKUP_CONFIRMED.
6. A stale lease or previously used lease is rejected. A deliberate new request
   after the next granted lease is allowed if the locker is available.
7. `demo off` stops mock lease renewal, not Wi-Fi. After 15 simulated seconds,
   the locker enters recovery. `demo on` resumes matching synchronization.
8. After a sensor/inventory/door timeout fault, `demo review` requests
   an explicit mock review on the next heartbeat. It is only a test fixture.
9. Disable demo mode for Node-RED integration. The real backend must decide
   whether a snapshot can reconcile; never blindly approve a recovery.

## MQTT interface

Broker: broker.hivemq.com:1883 (public test broker).
Prefix: bookcycle/demo-484236865525378049/locker/L01/

| Suffix | Direction | Purpose |
| --- | --- | --- |
| telemetry | device -> backend | Current readings every 3 simulated seconds |
| heartbeat | device -> backend | Every 5 seconds, snapshot + new lease challenge |
| event | device -> backend | Door transitions, start, completion, timeout, faults |
| command | backend -> device | SYNC, LEASE, DEPOSIT, PICKUP |
| ack | device -> backend | Accepted or reason for rejection; not proof of movement |
| sync | device -> backend | Synchronization required/completed |
| status | device -> broker | Best-effort MQTT Last Will OFFLINE string |

Commands are JSON, with `locker_id` L01, numeric `boot_id`, `session_id`,
`lease_id` copied from the device messages, unique `command_id`, and
`operation_id` for DEPOSIT/PICKUP. SYNC additionally requires boolean
`expected_occupied`; a reviewed fault requires `review_approved: true`.
A LEASE answers the newest heartbeat challenge. SYNC/LEASE grant 15 seconds of
authority, and each granted lease permits at most one access operation.
A new challenge response rotates the valid access lease. The demo and backend
should wait for an accepted grant before submitting a new access. Never blindly
retry an unlock after a missing ACK; reconcile first. Do not retain commands.
Boot/session values change on reboot/reconnect. `seq` is monotonic within
a device session. The Last Will is only a hint; heartbeat expiry is authoritative.

The device sends observed presence (PRESENT/EMPTY/UNKNOWN) independently of
operation and recovery health; actuator position is a commanded target only.
The door switch does not provide independent mechanical latch feedback.
Backend must persist pending operation IDs, compare matching snapshots, treat
sequence gaps/missing confirmations as ambiguous, and make listing commits
idempotent.

PubSubClient supports subscribing with QoS 1; this version publishes QoS 0.
The public demo proves real message round-trip, not durable exactly-once delivery.
No command replay on reconnect; a newly granted session requires synchronization.
For a stable group deployment, use an authenticated broker and QoS-1-capable
publisher for critical events with backend-level deduplication.

## Automated checks

```sh
g++ -std=c++17 -Wall -Wextra -pedantic tests/locker_logic_test.cpp -o locker-test
./locker-test
```

See TEST_RESULTS.md and the actual serial log for distinctions between tested
behavior and pending end-to-end requirements.
