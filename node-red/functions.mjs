// These functions are embedded into importable Node-RED function nodes.
export const routeDevice = String.raw`
const prefix = "bookcycle/demo-484236865525378049/locker/L01/";
if (!msg.topic?.startsWith(prefix) || msg.retain) return null;
const kind = msg.topic.slice(prefix.length);
if (!["telemetry","heartbeat","event","ack","sync","status"].includes(kind)) return null;
let payload = msg.payload;
if (Buffer.isBuffer(payload)) payload = payload.toString("utf8");
if (kind !== "status" && typeof payload === "string") {
    try { payload = JSON.parse(payload); } catch { return null; }
}
if (kind !== "status" && (!payload || payload.locker_id !== "L01")) return null;
return { envelope:{kind,payload} };
`;

export const queueIngress = String.raw`
// Send messages to the backend sequentially to preserve device order.
let queue = flow.get("ingressQueue") || [];
let busy = flow.get("ingressBusy") || false;
if (msg.done) busy = false;
else if (msg.envelope) {
    if (queue.length >= 128) {
        node.warn("Ingress queue full: packet gap will require reconciliation");
        return null;
    }
    queue.push(msg.envelope);
}
let next = null;
if (!busy && queue.length) {
    busy = true;
    next = {url:(env.get("BOOKCYCLE_API_URL") || "http://127.0.0.1:3001") + "/iot/messages",
        headers:{"Content-Type":"application/json"}, payload:queue.shift(), requestTimeout:3500};
}
flow.set("ingressQueue",queue);
flow.set("ingressBusy",busy);
return next;
`;

export const finishIngress = String.raw`
const response = msg.payload;
if (msg.statusCode !== 200 || !response || !response.accepted) {
    if (msg.statusCode !== 200) node.warn("Backend ingress failed: " + (msg.statusCode || "transport"));
    return [{done:true},null];
}
return [{done:true}, response.observation ? {payload:response.observation} : null];
`;

export const ingressError = 'node.warn("Backend transport error"); return {done:true};';

export const trackMqtt = String.raw`
const id = msg.status?.source?.id;
if (!id) return null;
const status = flow.get("mqttStatus") || {};
status[id] = msg.status.fill === "green";
flow.set("mqttStatus",status);
return null;
`;

export const pollDispatch = String.raw`
// Do not overlap dispatch polls or claim work without a connected MQTT link.
if (flow.get("dispatchBusy")) return null;
const status = flow.get("mqttStatus") || {};
flow.set("dispatchBusy",true);
return {url:(env.get("BOOKCYCLE_API_URL") || "http://127.0.0.1:3001") + "/iot/dispatch",
    headers:{"Content-Type":"application/json"}, requestTimeout:3500,
    payload:{mqtt_connected:status["mqtt-device-in"] === true && status["mqtt-command-out"] === true}};
`;

export const sendCommand = String.raw`
flow.set("dispatchBusy",false);
if (msg.statusCode !== 200 || !msg.payload) {
    node.warn("Backend dispatch unavailable");
    return [null,null];
}
const command = msg.payload.command;
const observation = msg.payload.observation;
let output = null;
if (observation) {
    const key = JSON.stringify([observation.online,observation.health,observation.available,observation.reason]);
    if (key !== flow.get("previousMonitorStatus")) {
        flow.set("previousMonitorStatus",key);
        output = {payload:observation};
    }
}
if (!command) return [null,output];
if (command.topic !== "bookcycle/demo-484236865525378049/locker/L01/command") return [null,output];
return [{topic:command.topic,payload:JSON.stringify(command.payload),qos:1,retain:false},output];
`;

export const dispatchError = 'flow.set("dispatchBusy",false); node.warn("Backend dispatch transport error"); return null;';

export const prepareThingsBoard = String.raw`
// Monitoring is one-way: never feed platform errors into the locker controller.
const o = msg.payload;
if (!o || o.locker_id !== "L01") return null;
const host = env.get("THINGSBOARD_URL");
const token = env.get("THINGSBOARD_DEVICE_TOKEN");
if (!host || !token) { node.status({fill:"grey",shape:"ring",text:"not configured"}); return null; }
if (!(host.startsWith("https://") || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(host))) {
    node.warn("ThingsBoard requires HTTPS except local testing"); return null;
}
const values = {
    locker_id:o.locker_id, online:o.online, health:o.health, available:o.available,
    door:o.door, presence:o.presence, sensor_valid:o.valid, alert:o.alert,
    operation:o.operation, lock_commanded:o.lock_commanded,
    boot_id:o.boot_id, session_id:o.session_id, seq:o.seq
};
if (o.valid && o.online && Number.isFinite(o.distance_cm)) values.distance_cm = o.distance_cm;
const data = {ts:o.online ? o.received_at : Date.now(), values};
return {_tbData:data, _tbTry:0, url:host.replace(/\/$/,"")+"/api/v1/"+encodeURIComponent(token)+"/telemetry",
    headers:{"Content-Type":"application/json"}, payload:data, requestTimeout:3000};
`;

export const handleThingsBoard = String.raw`
// Retry once at most; never log the URL because it contains the access token.
if (msg.statusCode >= 200 && msg.statusCode < 300) {
    if (flow.get("tbGap")) node.warn("ThingsBoard restored; monitor history may contain a gap");
    flow.set("tbGap",false);
    node.status({fill:"green",shape:"dot",text:"monitoring"});
    return [null,null];
}
flow.set("tbGap",true);
node.status({fill:"red",shape:"ring",text:"stale"});
node.warn("ThingsBoard telemetry failed: " + (msg.statusCode || "transport"));
if (msg._tbTry !== 0 || !msg._tbData || (msg.statusCode >= 400 && msg.statusCode < 500 && msg.statusCode !== 429)) return [null,null];
const host=env.get("THINGSBOARD_URL"),token=env.get("THINGSBOARD_DEVICE_TOKEN");
if (!host || !token) return [null,null];
return [{_tbData:msg._tbData,_tbTry:1,url:host.replace(/\/$/,"")+"/api/v1/"+encodeURIComponent(token)+"/telemetry",
    headers:{"Content-Type":"application/json"},payload:msg._tbData,requestTimeout:3000},null];
`;
