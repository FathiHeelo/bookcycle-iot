# 04 — ThingsBoard monitoring
Overlay this phase after phase 03. It replaces node-red/flows.json with the
combined routing and monitoring flow; no duplicate subscriptions.
Set the ThingsBoard endpoint and device token locally, then restart Node-RED.
Follow thingsboard/SETUP.md. The widget plan is a setup specification, not an
export from an authenticated ThingsBoard dashboard.

The HTTP telemetry adapter was tested with a local receiver and induced HTTP
503. Actual ThingsBoard cloud dashboard/history still needs account setup and
screenshots. No control traffic is sent from ThingsBoard.
