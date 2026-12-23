# ThingsBoard — device and dashboard

1. Sign in to the team's ThingsBoard instance (Cloud or CE).
2. Under Entities / Devices, add device **BookCycle Locker L01**.
3. Copy its device access token. Do not put it in Wokwi, GitHub, frontend
   code, screenshots or shared logs. Keep it in a local environment variable.
4. In the terminal that starts Node-RED, configure your own real endpoint:

PowerShell (replace placeholders locally):
```powershell
$env:THINGSBOARD_URL="https://YOUR-THINGSBOARD-HOST"
$env:THINGSBOARD_DEVICE_TOKEN="YOUR-DEVICE-TOKEN"
npm run node-red
```

bash:
```bash
export THINGSBOARD_URL="https://YOUR-THINGSBOARD-HOST"
export THINGSBOARD_DEVICE_TOKEN="YOUR-DEVICE-TOKEN"
npm run node-red
```

The flow sends timestamped JSON to
`POST /api/v1/<device-access-token>/telemetry` on that host. No credential
is embedded in the export. HTTPS is required except for localhost fixtures.
The HTTP adapter marks monitoring stale on failure and retries transient
failures once after two seconds; later successful observations mark restored.
There is no automatic historic backfill guarantee; a gap may remain.

5. Start the backend and restart Wokwi with demo controller disabled.
6. Inspect the device's Latest Telemetry. Expected keys are in widget-plan.json.
7. Create a dashboard named **BookCycle Locker Monitor**, add a device alias
   targeting BookCycle Locker L01, and create the widgets from widget-plan.json.
   Widget names differ between ThingsBoard versions; choose equivalents.
8. Demonstrate changing distance 35 → 8 → 35 cm through the virtual locker.
   Show live values and a time-series chart across the changes. Include
   the online/health widgets so a stale distance is not mistaken for new data.
9. During an outage the Node-RED log reports the failure. Restore the
   endpoint/token, restart if necessary, and verify new readings. Show any gap.
   Do not create physical or RPC control widgets for this public demo.

Official resources:
- https://thingsboard.io/docs/reference/http-api/getting-connected/
- https://thingsboard.io/docs/reference/http-api/telemetry/

Evidence status: local HTTP receiver tested, actual authenticated ThingsBoard
dashboard and history pending. The widget plan is not a server-export JSON.
