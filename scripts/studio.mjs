import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { access, mkdir, open, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { checkEnvironment, data, origin, port, root, runtimeFile, workbuddyHome } from '../src/config.mjs';

async function instance() {
  try {
    const marker=JSON.parse(await readFile(runtimeFile,'utf8'));
    if (!Number.isInteger(marker.port) || marker.port<1 || marker.port>65535) return null;
    const response=await fetch(origin(marker.port)+'/healthz',{signal:AbortSignal.timeout(700)});
    const health=await response.json();
    return response.ok && health.service==='agame-studio' && health.instance===marker.instance ?
      {marker,health} : null;
  } catch { return null; }
}
function printStatus(current) {
  console.log('AGame Studio  '+origin(current.marker.port)+'/');
  console.log('Data         '+data);
  console.log('Enabled      '+(current.health.active?.join(', ')||'Configure agents in the workbench'));
  if(current.marker.log) console.log('Server log   '+path.join(data,'logs',current.marker.log));
}
function freePort() {
  if (!port) return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const probe=createServer();
    probe.once('error',error=>reject(new Error('Port '+port+' is unavailable ('+error.code+'). Set STUDIO_PORT to a free port.')));
    probe.listen(port,'127.0.0.1',()=>probe.close(resolve));
  });
}
async function start() {
  const previous=await instance();
  if (previous) {
    if (port && previous.marker.port!==port) throw new Error('This data directory is already listening on port '+previous.marker.port+'. Stop it before changing ports, or set STUDIO_DATA.');
    printStatus(previous);
    return;
  }
  await freePort();
  const logs=path.join(data,'logs');
  await mkdir(logs,{recursive:true});
  const logName='studio-'+new Date().toISOString().replaceAll(/[:.]/g,'-')+'-'+randomUUID().slice(0,8)+'.log';
  const logFile=path.join(logs,logName);
  const log=await open(logFile,'ax');
  let child,spawnError;
  try {
    child=spawn(process.execPath,['src/server.mjs'],{cwd:root,env:{...process.env,STUDIO_DATA:data,STUDIO_PORT:String(port),STUDIO_LAUNCH_LOG:logName},detached:true,windowsHide:true,stdio:['ignore',log.fd,log.fd]});
    child.once('error',error=>{spawnError=error});
    child.unref();
  } finally { await log.close(); }
  const deadline=Date.now()+12_000;
  do {
    const now=await instance();
    if (now && (!port || now.marker.port===port)) {printStatus(now);return}
    if (spawnError || child.exitCode!==null) break;
    await delay(250);
  } while(Date.now()<deadline);
  const last=(await readFile(logFile,'utf8')).trim().split(/\r?\n/).slice(-3).join('\n');
  throw new Error('Startup did not become ready. Log: '+logFile+'\n'+(spawnError?.message??last));
}
async function stop(){
  const current=await instance();
  if(!current) {console.log('AGame Studio is not running for '+data);return}
  const {marker}=current;
  const response=await fetch(origin(marker.port)+'/internal/shutdown',{
    method:'POST',headers:{Authorization:'Bearer '+marker.token},signal:AbortSignal.timeout(2000)
  });
  if(!response.ok) throw new Error('Stop request failed: HTTP '+response.status);
  const deadline=Date.now()+20_000;
  while(Date.now()<deadline) {
    try {
      const latest=JSON.parse(await readFile(runtimeFile,'utf8'));
      if(latest.instance!==marker.instance) break;
    } catch(error) {
      if(error.code==='ENOENT') break;
      throw error;
    }
    await delay(250);
  }
  if(Date.now()>=deadline) throw new Error('Shutdown is still in progress. Check the server log.');
  console.log('AGame Studio stopped.');
}

try {
  checkEnvironment();
  const action=process.argv[2]??'start';
  if(action==='start') await start();
  else if(action==='stop') await stop();
  else if(action==='status') {
    const current=await instance();
    if(current) printStatus(current);
    else {console.log('AGame Studio is not running for '+data);process.exitCode=1}
  } else if(action==='doctor') {
    const {discover}=await import('../src/agents.mjs');
    await import('node:sqlite');
    await mkdir(data,{recursive:true});
    await access(data,constants.W_OK);
    const current=await instance();
    console.log('Node.js      '+process.version);
    console.log('SQLite       available');
    const clients=await discover(workbuddyHome);
    for(const [id,cli] of clients)console.log('Detected     '+id+' '+cli.version+' '+(cli.model??''));
    if(!clients.size)console.log('No CLI found. You can configure an API in the workbench.');
    if(current) printStatus(current);
    else {await freePort();console.log('Data         '+data+' (writable)');console.log('Port         '+(port||'automatic')+' (available)')}
  } else throw new Error('Usage: Start-Studio.cmd [start|stop|status|doctor]');
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}
