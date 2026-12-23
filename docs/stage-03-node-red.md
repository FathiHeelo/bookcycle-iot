# 03 — Node-RED and authoritative backend foundation
Node-RED cannot decide inventory ownership itself. This phase includes the
minimal persistent Node.js/SQLite API on which the flows depend, rather than
two competing state machines.

1. Overlay the files on phase 02; run `npm ci`.
2. Terminal 1: `npm run backend`. API is loopback port 3001.
3. Terminal 2: `npm run node-red`. Editor: http://127.0.0.1:1880/red/
4. Restart the **same** Wokwi project, leaving the mock controller disabled.
5. MQTT input receives the actual topic prefix; Node-RED queues inbound
   messages in order, sends them to the API and publishes only approved commands.
   The API handles freshness, leases, ACK timeout and operation recovery.
6. See GET http://127.0.0.1:3001/api/lockers/L01 and the backend's logs
   http://127.0.0.1:3001/api/logs. An API client can use the endpoints in
   docs/api-contract.md, or install phase 05 for the integration console.
7. `npm test` runs state policy tests. Phase 05 includes the real local flow test.

The editable Node-RED export is node-red/flows.json. Import into an empty
workspace if doing it manually instead of the launcher. Configure the same broker
and API URL; do not import a second concurrent routing flow. The tests use the
local fixture broker; the live Wokwi uses the public demo broker.
