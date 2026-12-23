# 05 — PWA integration and end-to-end checks
Overlay on stage 04. The SQLite API is already used by Node-RED, so now the
frontend talks to that same API. This stage adds an adapter and local integration
console; it does not overwrite the separate React PWA or existing AI work.

Run `npm run backend` and `npm run node-red`, then open:
http://127.0.0.1:3001/demo/

Use the same Wokwi project. Choose mock identity, create draft, request deposit,
observe the Wokwi operation, and collect using the second mock identity.
The test console accepts QR content L01; the real PWA can pass its scanned
value to the adapter. See docs/api-contract.md.

`npm run test:integration` runs actual local Node-RED, Aedes MQTT, SQLite, and
an HTTP receiver substituting for ThingsBoard, plus a mock ESP protocol client.
It verifies routing, publication/collection, competing pickup requests, platform
outage/restoration, and Node-RED shutdown. Direct public MQTT DNS was unavailable
from the coding environment, so the live Wokwi -> Node-RED -> cloud path still
requires the team's network and ThingsBoard credentials.
