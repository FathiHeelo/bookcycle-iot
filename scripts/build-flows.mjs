import fs from 'node:fs';
import * as f from '../node-red/functions.mjs';

const I = 'bookcycle-routing', T = 'bookcycle-monitoring';
const tab=(id,label)=>({id,type:'tab',label,disabled:false,info:'BookCycle IoT virtual locker only.'});
const func=(id,z,name,code,outputs,x,y,wires)=>({id,z,type:'function',name,func:code,outputs,timeout:0,noerr:0,initialize:'',finalize:'',libs:[],x,y,wires});
const http=(id,z,name,x,y,wires)=>({id,z,type:'http request',name,method:'POST',ret:'obj',paytoqs:'ignore',url:'',tls:'',persist:false,proxy:'',insecureHTTPParser:false,authType:'',senderr:false,headers:[],x,y,wires});
const inject=(id,z,name,repeat,x,y,wires)=>({id,z,type:'inject',name,props:[{p:'payload'}],repeat,crontab:'',once:true,onceDelay:0.8,topic:'',payload:'',payloadType:'date',x,y,wires});
const catcher=(id,z,name,scope,x,y,wires)=>({id,z,type:'catch',name,scope,uncaught:false,x,y,wires});
const stage3=[
  tab(I,'03 · MQTT routing + automation'),
  { id:'broker-config',type:'mqtt-broker',name:'BookCycle simulation broker',broker:'${MQTT_HOST}',port:'${MQTT_PORT}',clientid:'',autoConnect:true,usetls:false,protocolVersion:'4',keepalive:'15',cleansession:true,autoUnsubscribe:true,birthTopic:'',birthQos:'0',birthPayload:'',closeTopic:'',closeQos:'0',closePayload:'',willTopic:'',willQos:'0',willPayload:'' },
  { id:'mqtt-device-in',type:'mqtt in',z:I,name:'Wokwi messages',topic:'bookcycle/demo-484236865525378049/locker/L01/#',qos:'1',datatype:'utf8',broker:'broker-config',nl:false,rap:true,rh:0,inputs:0,x:130,y:100,wires:[['route-device']] },
  func('route-device',I,'Validate & route',f.routeDevice,1,335,100,[['queue-ingress']]),
  func('queue-ingress',I,'Ordered ingest queue',f.queueIngress,1,545,100,[['api-ingress']]),
  http('api-ingress',I,'POST /iot/messages',755,100,[['finish-ingress']]),
  func('finish-ingress',I,'Release queue / monitor',f.finishIngress,2,970,100,[['queue-ingress'],['monitor-out']]),
  catcher('catch-ingress',I,'Ingest HTTP failure',['api-ingress'],315,170,[['ingress-error']]),
  func('ingress-error',I,'Release after error',f.ingressError,1,545,170,[['queue-ingress']]),
  { id:'mqtt-state',type:'status',z:I,name:'MQTT connection state',scope:['mqtt-device-in','mqtt-command-out'],x:155,y:250,wires:[['track-mqtt']] },
  func('track-mqtt',I,'Record link status',f.trackMqtt,1,380,250,[[]]),
  inject('dispatch-timer',I,'Poll backend every .5s','0.5',150,320,[['poll-dispatch']]),
  func('poll-dispatch',I,'Gate dispatch on MQTT',f.pollDispatch,1,400,320,[['api-dispatch']]),
  http('api-dispatch',I,'POST /iot/dispatch',625,320,[['send-command']]),
  func('send-command',I,'Route one approved command',f.sendCommand,2,850,320,[['mqtt-command-out'],['monitor-out']]),
  {id:'mqtt-command-out',type:'mqtt out',z:I,name:'Wokwi commands (no retain)',topic:'',qos:'1',retain:'false',respTopic:'',contentType:'',userProps:'',correl:'',expiry:'',broker:'broker-config',x:1120,y:300,wires:[]},
  catcher('catch-dispatch',I,'Dispatch HTTP failure',['api-dispatch'],280,390,[['dispatch-error']]),
  func('dispatch-error',I,'Release poll after error',f.dispatchError,1,520,390,[[]]),
  {id:'monitor-out',type:'link out',z:I,name:'Accepted monitor observations',mode:'link',links:[],x:1195,y:160,wires:[]}
];
const monitoring=[
  tab(T,'04 · ThingsBoard monitoring'),
  {id:'monitor-in',type:'link in',z:T,name:'Accepted observations',links:['monitor-out'],x:95,y:100,wires:[['prepare-tb']]},
  func('prepare-tb',T,'Build ThingsBoard telemetry',f.prepareThingsBoard,1,315,100,[['tb-http']]),
  {...http('tb-http',T,'POST device telemetry',560,100,[['tb-result']]),ret:'txt'},
  func('tb-result',T,'Status & bounded retry',f.handleThingsBoard,2,805,100,[['tb-delay'],[]]),
  {id:'tb-delay',type:'delay',z:T,name:'Retry after 2 seconds',pauseType:'delay',timeout:'2',timeoutUnits:'seconds',rate:'1',nbRateUnits:'1',rateUnits:'second',randomFirst:'1',randomLast:'5',randomUnits:'seconds',drop:false,allowrate:false,outputs:1,x:560,y:180,wires:[['tb-http']]},
  catcher('tb-catch',T,'ThingsBoard HTTP failure',['tb-http'],320,240,[['tb-result']])
];
fs.writeFileSync('node-red/flows.stage03.json',JSON.stringify(stage3,null,2)+'\n');
const full=structuredClone(stage3);
full.find(x=>x.id==='monitor-out').links=['monitor-in'];
full.push(...monitoring);
fs.writeFileSync('node-red/flows.json',JSON.stringify(full,null,2)+'\n');
console.log('Generated stage 03 and combined stage 04 flows');
