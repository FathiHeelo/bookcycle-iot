import http from 'node:http';
import path from 'node:path';
import { mkdirSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { LockerService } from './store.mjs';
import { ApiError } from './contract.mjs';

async function jsonBody(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 32768) throw new ApiError(413,'BODY_TOO_LARGE');
  }
  try { return JSON.parse(data || '{}'); }
  catch { throw new ApiError(400,'INVALID_JSON'); }
}

// Local educational API: bind loopback; expose no real access-control system.
export function createServer(service, { allowedOrigin = 'http://localhost:5173' } = {}) {
  return http.createServer(async (req,res) => {
    const origin = req.headers.origin;
    if (origin === allowedOrigin) res.setHeader('Access-Control-Allow-Origin',origin);
    res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers','Content-Type');
    res.setHeader('Content-Type','application/json; charset=utf-8');
    const reply = (status, data) => { res.writeHead(status);res.end(JSON.stringify(data)); };
    try {
      if (req.method === 'OPTIONS') return reply(204,{});
      const url = new URL(req.url,'http://localhost');
      if (req.method === 'GET') {
        if (['/demo','/demo/','/demo/demo.mjs','/demo/adapter.mjs'].includes(url.pathname)) {
          if (url.pathname === '/demo') { res.writeHead(302,{Location:'/demo/'});res.end();return; }
          const file = url.pathname === '/demo/' ? 'demo.html' : url.pathname.split('/').pop();
          res.setHeader('Content-Type',file.endsWith('.html')?'text/html; charset=utf-8':'text/javascript; charset=utf-8');
          res.writeHead(200); return res.end(readFileSync(new URL('../pwa/'+file,import.meta.url)));
        }
        if (url.pathname === '/health') return reply(200,{ok:true});
        if (url.pathname === '/api/lockers/L01') return reply(200,service.status());
        if (url.pathname === '/api/listings') return reply(200,service.listings());
        if (url.pathname === '/api/logs') return reply(200,service.logs());
        const match = url.pathname.match(/^\/api\/operations\/([^/]+)$/);
        if (match) {
          const op = service.operation(match[1]);
          return op ? reply(200,op) : reply(404,{error:'NOT_FOUND'});
        }
      }
      if (req.method === 'POST') {
        const body = await jsonBody(req);
        if (url.pathname === '/iot/messages') return reply(200,service.ingest(body.kind,body.payload));
        if (url.pathname === '/iot/dispatch') return reply(200,service.dispatch(body.mqtt_connected));
        if (url.pathname === '/api/drafts') return reply(201,service.draft(body));
        if (url.pathname === '/api/operations') {
          service.status();
          const op = service.request(body);
          return op ? reply(202,op) : reply(409,{error:'BUSY_OR_UNAVAILABLE'});
        }
        if (url.pathname === '/api/review') return reply(200,service.review(body));
      }
      return reply(404,{error:'NOT_FOUND'});
    } catch(err) {
      if (!(err instanceof ApiError)) console.error('API error:',err.message);
      reply(err instanceof ApiError ? err.status : 500,{error:err instanceof ApiError ? err.message : 'INTERNAL_ERROR'});
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const databasePath = process.env.BOOKCYCLE_DB || 'data/bookcycle.sqlite';
  mkdirSync(path.dirname(databasePath),{recursive:true});
  const service = new LockerService({path:databasePath,
    heartbeatTimeout:Number(process.env.HEARTBEAT_TIMEOUT_MS || 15000)});
  const server = createServer(service,{allowedOrigin:process.env.PWA_ORIGIN || 'http://localhost:5173'});
  const timer = setInterval(()=>service.status(),1000);
  server.listen(Number(process.env.PORT || 3001),'127.0.0.1',()=>console.log('BookCycle demo API running on loopback'));
  process.on('SIGINT',()=>{ clearInterval(timer);server.close(()=>{service.close();process.exit(0);}); });
}
