import http from 'node:http';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import RED from 'node-red';
import express from 'express';

process.env.MQTT_HOST ||= 'broker.hivemq.com';
process.env.MQTT_PORT ||= '1883';
process.env.BOOKCYCLE_API_URL ||= 'http://127.0.0.1:3001';
const userDir = path.resolve(process.env.NODE_RED_USER_DIR || '.node-red');
mkdirSync(userDir,{recursive:true});
const app = express();
const server = http.createServer(app);
RED.init(server,{
  userDir,
  flowFile:path.resolve(process.env.BOOKCYCLE_FLOW_FILE || 'node-red/flows.json'),
  httpAdminRoot:'/red',
  httpNodeRoot:'/flow',
  uiPort:Number(process.env.NODE_RED_PORT || 1880),
  disableEditor:process.env.NODE_RED_DISABLE_EDITOR === '1',
  credentialSecret:process.env.NODE_RED_CREDENTIAL_SECRET,
  logging:{console:{level:'info',metrics:false,audit:false}}
});
app.use('/red',RED.httpAdmin);
app.use('/flow',RED.httpNode);
server.listen(Number(process.env.NODE_RED_PORT || 1880),'127.0.0.1',async()=>{
  await RED.start();
  console.log('BOOKCYCLE_NODE_RED_READY');
});
process.on('SIGTERM',async()=>{await RED.stop();server.close(()=>process.exit(0));});
process.on('SIGINT',async()=>{await RED.stop();server.close(()=>process.exit(0));});
