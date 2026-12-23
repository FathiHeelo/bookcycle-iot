import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import { LockerService } from '../../backend/store.mjs';
import { createServer } from '../../backend/server.mjs';
import { createBookCycleApi } from '../../pwa/adapter.mjs';
import { TOPIC_BASE } from '../../backend/contract.mjs';

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function listen(server) {
  server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port;
}
async function until(fn,label,timeout=15000) {
  const start=Date.now();
  while(Date.now()-start<timeout) {
    if(await fn()) return;
    await sleep(75);
  }
  throw new Error('Timed out: '+label);
}

test('real local MQTT broker + Node-RED + SQLite API + ThingsBoard HTTP fixture', {timeout:60000}, async(t)=>{
  const evidenceDir=process.env.BOOKCYCLE_EVIDENCE_DIR || '.local-evidence';
  await mkdir(evidenceDir,{recursive:true});
  const temp=await mkdtemp(path.join(os.tmpdir(),'bookcycle-flow-'));
  const broker=await Aedes.createBroker();
  const brokerServer=net.createServer(broker.handle);
  const brokerPort=await listen(brokerServer);
  const service=new LockerService({path:path.join(temp,'test.sqlite'),heartbeatTimeout:7000,gatewayTimeout:3500,ackTimeout:5000});
  const api=createServer(service);
  const apiPort=await listen(api);
  let tbFail=false, tbFailures=0;
  const history=[];
  const tbServer=http.createServer(async(req,res)=>{
    let input='';
    for await (const chunk of req) input+=chunk;
    if(req.url !== '/api/v1/mock-test-token/telemetry') {res.writeHead(404);res.end();return;}
    if(tbFail) {tbFailures++;res.writeHead(503);res.end('unavailable');return;}
    history.push(JSON.parse(input));res.writeHead(200);res.end('{}');
  });
  const tbPort=await listen(tbServer);
  const placeholder=net.createServer();
  const redPort=await listen(placeholder);
  await new Promise(r=>placeholder.close(r));
  const child=spawn(process.execPath,['node-red/run.mjs'],{env:{...process.env,MQTT_HOST:'127.0.0.1',
    MQTT_PORT:String(brokerPort),BOOKCYCLE_API_URL:'http://127.0.0.1:'+apiPort,
    NODE_RED_USER_DIR:path.join(temp,'node-red'),NODE_RED_PORT:String(redPort),NODE_RED_DISABLE_EDITOR:'1',
    THINGSBOARD_URL:'http://127.0.0.1:'+tbPort,THINGSBOARD_DEVICE_TOKEN:'mock-test-token'},stdio:['ignore','pipe','pipe']});
  let log='';
  child.stdout.on('data',x=>log+=x);child.stderr.on('data',x=>log+=x);
  let client,beats;
  t.after(async()=>{
    clearInterval(beats);
    if(client) await client.endAsync(true);
    if(child.exitCode===null) {child.kill('SIGTERM');await Promise.race([once(child,'exit'),sleep(2500)]);}
    if(child.exitCode===null) child.kill('SIGKILL');
    await new Promise(r=>broker.close(r));
    await Promise.all([brokerServer,api,tbServer].map(s=>new Promise(r=>s.close(r))));
    service.close();
    await writeFile(path.join(evidenceDir,'node-red-local-runtime.log'),log);
    await rm(temp,{recursive:true,force:true});
  });
  await until(()=>log.includes('BOOKCYCLE_NODE_RED_READY'),'Node-RED started',20000);
  await until(()=>service.state().mqttConnected,'Node-RED MQTT link',12000);
  client=await mqtt.connectAsync('mqtt://127.0.0.1:'+brokerPort,{clientId:'virtual-esp-test',reconnectPeriod:0});
  await client.subscribeAsync(TOPIC_BASE+'command',{qos:1});
  let seq=0, lease=100, presence='EMPTY',door='CLOSED',health='RECOVERY',operation='IDLE',opId='';
  let chain=Promise.resolve(), mockError;
  async function emit(kind,extra={}) {
    const data={locker_id:'L01',boot_id:123,session_id:456,seq:++seq,uptime_ms:seq*100,door,presence,valid:true,
      distance_cm:presence==='PRESENT'?8:35,operation,health,lock_commanded:operation==='IDLE'?'LOCKED':'UNLOCKED',
      alert:false,operation_id:opId,...extra};
    await client.publishAsync(TOPIC_BASE+kind,JSON.stringify(data),{qos:0,retain:false});
  }
  async function heartbeat(){await emit('heartbeat',{lease_id:++lease});}
  client.on('message',(topic,bytes)=>{
    chain=chain.then(async()=>{
      const c=JSON.parse(bytes.toString());
      await emit('ack',{command_id:c.command_id,operation_id:c.operation_id,result:'ACCEPTED'});
      if(c.action==='SYNC') {health='HEALTHY';await emit('sync',{event:'RECOVERY_COMPLETE'});}
      if(['DEPOSIT','PICKUP'].includes(c.action)) {
        operation=c.action==='DEPOSIT'?'DEPOSITING':'COLLECTING';opId=c.operation_id;
        await emit('event',{event:c.action+'_STARTED'});
      }
    }).catch(e=>{mockError=e;});
  });
  await emit('sync',{event:'SYNC_REQUIRED'});
  await heartbeat();
  beats=setInterval(()=>{chain=chain.then(heartbeat).catch(e=>{mockError=e;});},1800);
  await until(()=>service.status().available,'device synchronized');
  const frontend=createBookCycleApi('http://127.0.0.1:'+apiPort);
  assert.equal((await frontend.locker()).health,'HEALTHY');
  assert.match(await (await fetch('http://127.0.0.1:'+apiPort+'/demo/')).text(),/BookCycle IoT/);
  const request=async(url,body)=>fetch('http://127.0.0.1:'+apiPort+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const draft=await (await request('/api/drafts',{userId:'student-01',title:'Calculus'})).json();
  const d=await request('/api/operations',{requestId:'dep-1',userId:'student-01',action:'DEPOSIT',listingId:draft.id});
  assert.equal(d.status,202);
  const dep=await d.json();
  await until(()=>service.operation(dep.id).started,'deposit command received by MQTT and acknowledged');
  assert.equal(service.listings().length,0);
  // Monitoring outage must not stop the IoT operation or corrupt storage.
  tbFail=true;
  await (chain=chain.then(async()=>{door='OPEN';await emit('event',{event:'DOOR_OPENED'});presence='PRESENT';
    await emit('telemetry',{event:'TELEMETRY'});door='CLOSED';await emit('event',{event:'DOOR_CLOSED'});
    operation='IDLE';await emit('event',{event:'DEPOSIT_CONFIRMED'});opId='';}));
  await until(()=>service.operation(dep.id).status==='COMPLETED','deposit confirmed in SQLite');
  await until(()=>tbFailures>=1,'monitor HTTP outage observed');
  assert.equal(service.listings()[0].status,'PUBLISHED');
  tbFail=false;
  await until(()=>history.some(x=>x.values?.presence==='PRESENT'),'ThingsBoard fixture restored with current data');
  await until(()=>service.status().available,'new pickup lease');
  const replies=await Promise.all(['student-02','student-03'].map((userId,i)=>request('/api/operations',{
    requestId:'pickup-'+i,userId,action:'PICKUP',listingId:draft.id})));
  assert.deepEqual(replies.map(x=>x.status).sort(),[202,409]);
  const pick=await replies.find(x=>x.status===202).json();
  await until(()=>service.operation(pick.id).started,'pickup command reached MQTT');
  await (chain=chain.then(async()=>{door='OPEN';await emit('event',{event:'DOOR_OPENED'});presence='EMPTY';
    door='CLOSED';await emit('event',{event:'DOOR_CLOSED'});operation='IDLE';
    await emit('event',{event:'PICKUP_CONFIRMED'});opId='';}));
  await until(()=>service.operation(pick.id).status==='COMPLETED','pickup committed in SQLite');
  assert.equal(service.listings().length,0);
  assert.equal(service.get('SELECT status FROM listings WHERE id=?',draft.id).status,'COLLECTED');
  assert.equal(mockError,undefined);
  assert.ok(history.some(x=>Number.isFinite(x.values.distance_cm)));
  assert.ok(history.every(x=>Number.isFinite(x.ts)));
  console.log('PASS actual MQTT/Node-RED round-trip, deposit, simultaneous pickup, collection, HTTP monitor outage/restore');
  // Stop runtime; backend must stop granting access after the gateway timer.
  clearInterval(beats);
  child.kill('SIGTERM');
  await once(child,'exit');
  await until(()=>!service.status().online && !service.status().available,'gateway expired',6000);
  console.log('PASS Node-RED stopped: backend marked device offline/unavailable');
  await writeFile(path.join(evidenceDir,'local-thingsboard-http-fixture.json'),JSON.stringify({requests:history,failedRequests:tbFailures},null,2));
});
