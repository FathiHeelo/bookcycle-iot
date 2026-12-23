# Test results — Wokwi MQTT

## Verified in live Wokwi project

- Compilation completed successfully after renaming the global transport
  variable to mqttLink (ESP32's platform headers already define link()).
- Wi-Fi connected to Wokwi-GUEST using the public gateway.
- MQTT_CONNECTED to the HiveMQ public broker.
- Mock controller's actual MQTT SYNC request was accepted; recovery completed.
- MQTT deposit request accepted, door opened/closed, stable presence observed,
  DEPOSIT_CONFIRMED emitted with the same operation ID.
- Two requests crossing a lease rotation rejected with STALE_LEASE, without
  starting the operation. A fresh pickup request was accepted.
- Pickup confirmed following opening, removal, and closure.
- Demo controller disabled: no lease renewal; after 15 simulated seconds,
  RECOVERY_REQUIRED emitted while the simulated lock remained commanded locked.
- Demo controller enabled: fresh synchronization restored HEALTHY.
- Project saved to the user's account; Save button disabled after saving.
- The demo runs on simulation time, slower than wall clock in the tested browser.

The text log was extracted from the live Serial Monitor. Serial telemetry
alone does not prove every publication reached an independent subscriber.
Command ACKs and state transitions after commands went through the actual
broker demonstrate publish/subscribe loopback. Node-RED is not connected yet.

## Local state-machine test coverage

Nine grouped C++ tests passed: correct and wrong access type, concurrent access,
pickup, door threshold/clear/no-change, no-open timeout, sensor-fault grace,
interruption with matching reviewed snapshot required, unexpected occupancy,
boot gating, invalid sensor at completion. These do not replace real network
and backend tests.

## Still pending

- Independent Node-RED subscriber/publisher and durable backend state.
- ThingsBoard live/history and platform outage test.
- Actual Wi-Fi/broker disconnection and ESP reset mid-operation in Wokwi;
  implemented/reasoned local gating is not proof of end-to-end resilience.
- Standalone duplicate-command and lost-message integration tests.
- Durable pending-operation recovery, database consistency, and concurrent
  HTTP requests. The mock controller is not authoritative inventory storage.
- AI/PWA integration and official final test suite T01-T16.
- Physical hardware, independent lock feedback, protected production access.
