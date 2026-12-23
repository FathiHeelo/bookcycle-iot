# 02 — MQTT + device recovery
Overlay this phase onto the same firmware/ directory. The live project already
contains these files: https://wokwi.com/projects/484236865525378049
For standalone MQTT testing, explicitly enable the mock controller with
`demo on` in Wokwi's Serial Monitor. Wait for RECOVERY_COMPLETE; button
commands travel through the actual broker. Restart to disable the mock
controller when connecting Node-RED.
See firmware/README.md and the live serial evidence.
