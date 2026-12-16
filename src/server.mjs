import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { checkEnvironment, root, data, port, runtimeFile, preview, workbuddyHome } from './config.mjs';
import { openStudio, stages } from './studio.mjs';
import { artifactBytes, createRunner, verifyConnection, godotBytes, logPath } from './runner.mjs';
import { godotBinding } from './godot.mjs';

import {createAgents,discover,roles,roleFor} from './agents.mjs';

checkEnvironment();
const instance = randomUUID();
const stopToken = randomBytes(32).toString('hex');
const publicFiles = {
  '/agents.js':['agents.js','text/javascript'],
  '/workflow.js':['workflow.js','text/javascript'],
  '/workflow.css':['workflow.css','text/css'],
  '/artboard.js':['artboard.js','text/javascript'],
  '/icons.js':['icons.js','text/javascript'],
  '/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/style.css':['style.css','text/css'],'/task-space.html':['task-space.html','text/html'],'/task-space.js':['task-space.js','text/javascript'],'/space.css':['space.css','text/css']};
const safeHeaders = {
  'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
};
await mkdir(data,{recursive:true});
const binaries=await discover(workbuddyHome);
const shutdownSignal=new AbortController();
let agents;
function requireRoles(project,selected){
  const routing=db.routing(project);
  for(const role of selected){
    if(!agents.active(routing[role]))throw new Error('项目有未接入的执行端，请前往「Agent 接入」检查分工');
  }
}
function health(){
  const clients=agents.list();
  return {codex:clients.some(c=>c.id==='codex'&&c.available),active:clients.filter(c=>c.enabled&&c.available).map(c=>c.id)};
}

function send(res,status,body,type='application/json',headers={}) {
  res.writeHead(status,{...safeHeaders,'Content-Type':type+'; charset=utf-8',...headers});
  res.end(type==='application/json' ? JSON.stringify(body) : body);
}
async function parseBody(req) {
  let size=0;
  const chunks=[];
  for await (const chunk of req) {
    size+=chunk.length;
    if (size>96_000) throw new Error('请求过大');
    chunks.push(chunk);
  }
  let body;
  try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'))}
  catch{throw new Error('JSON 请求格式错误')}
  if (!body || typeof body!=='object' || Array.isArray(body)) throw new Error('请发送 JSON 对象');
  return body;
}

let db,runner,owner,closing=false,runtimeWritten=false;
const server=http.createServer(async(req,res)=>{
  if (!db || closing) return send(res,503,{error:'工作台尚未就绪'});
  const address = server.address();
  const hosts = ['127.0.0.1:'+address.port,'localhost:'+address.port];
  if (!hosts.includes(req.headers.host)) return send(res,403,{error:'仅支持本机访问'});
  const url = new URL(req.url,'http://'+hosts[0]);
  const pathname=url.pathname;
  try {
    if (req.method==='POST' && pathname==='/internal/shutdown') {
      const presented = Buffer.from(req.headers.authorization??'');
      const expected = Buffer.from('Bearer '+stopToken);
      if (presented.length!==expected.length || !timingSafeEqual(presented,expected))
        return send(res,403,{error:'无权停止工作台'});
      send(res,202,{stopping:true},'application/json',{'Connection':'close'});
      setImmediate(shutdown);
      return;
    }
    if (req.method==='GET') {
      if (pathname==='/examples/neon-rush/') {
        const page=await readFile(path.join(root,'examples','neon-rush','index.html'));
        return send(res,200,page,'text/html',{
          'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        });
      }
      if (pathname==='/healthz') return send(res,200,{service:'agame-studio',instance,...health()});
      if (pathname==='/api/meta') return send(res,200,{projects:db.projects(),stages,...health(),agents:agents.list(),taskSpace:true,preview});
      const project = /^\/api\/projects\/([a-f0-9-]+)$/.exec(pathname);
      if (project) return send(res,200,db.view(project[1]));
      const detail = /^\/api\/projects\/([a-f0-9-]+)\/tasks\/([a-f0-9-]+)$/.exec(pathname);
      if (detail) {
        const result=db.detail(detail[1],detail[2]);
        const binding=await godotBinding(data,detail[1],detail[2]);
        return send(res,200,{...result,godotScripts:binding?.scripts??[]});
      }
      const evidence = /^\/(artifact|log|godot)\/([a-f0-9-]+)\/([a-f0-9-]+)\/([a-f0-9-]+)$/.exec(pathname);
      if (evidence) {
        const [,mode,projectId,taskId,runId]=evidence;
        const {task,runs}=db.detail(projectId,taskId);
        const run=runs.find(row=>row.id===runId);
        if (!run) return send(res,404,{error:'找不到本任务的运行'});
        if (mode==='godot') {
          if (!run.godot) return send(res,404,{error:'没有本次运行的引擎报告'});
          return send(res,200,await godotBytes(data,projectId,run),'text/plain');
        }
        if (mode==='log') {
          const logFile=logPath(data,projectId,run);
          const info=await stat(logFile).catch(()=>null);
          const contents=info?.size && info.size<=250_000 ? await readFile(logFile) : '暂无日志。';
          return send(res,200,contents,'text/plain');
        }
        if (run.phase!=='build' || run.status!=='passed') return send(res,404,{error:'交付尚未生成'});
        const bytes=await artifactBytes(data,task,run);
        return send(res,200,bytes,task.kind==='html'?'text/html':'text/plain',{'Content-Security-Policy':"sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"});
      }
      if (Object.hasOwn(publicFiles,pathname)) {
        const [file,type]=publicFiles[pathname];
        return send(res,200,await readFile(path.join(root,'public',file)),type);
      }
      return send(res,404,{error:'找不到页面'});
    }
    if (req.method!=='POST') return send(res,405,{error:'不支持该操作'});
    if (!hosts.some(host=>req.headers.origin==='http://'+host) || !req.headers['content-type']?.startsWith('application/json'))
      return send(res,403,{error:'仅接受来自本机工作台的 JSON 请求'});
    const input=await parseBody(req);
    let output;
    const route=/^\/api\/projects\/([a-f0-9-]+)\/routes(?:\/([a-f0-9-]+)\/launch)?$/.exec(pathname);
    const assignment=/^\/api\/projects\/([a-f0-9-]+)\/agents$/.exec(pathname);
    if(pathname==='/api/agents/scan'){
      await agents.scan();
      output=agents.list();
    }else if(pathname==='/api/agents/configure'){
      agents.configure(input);
      output=agents.list();
    }else if(pathname==='/api/agents/test'){
      const signal=AbortSignal.any([shutdownSignal.signal,AbortSignal.timeout(60_000)]);
      output=await agents.test(input.id,client=>verifyConnection(client,data,signal));
    }else if(assignment){
      if(!roles.every(role=>agents.active(input[role])))throw new Error('请选择已启用且可用的执行端');
      output=db.saveRouting(assignment[1],input);
    }else if(route){
      requireRoles(route[1],route[2]||input.steps?roles.slice(1):input.preview?['plan']:roles);
      output=route[2]?db.launchRoute(route[1],route[2],input.steps):db.addRoute(route[1],input);
    }
    else if(pathname==='/api/projects'){
      if(input.provider&&!agents.active(input.provider))throw new Error('请先接入所选 Agent');
      output=db.addProject(input,input.provider||health().active[0]||'codex');
    }
    else {
      const target=/^\/api\/projects\/([a-f0-9-]+)\/(settings|refs|tasks)(?:\/([a-f0-9-]+)\/(dispatch|accept|return|annotate|unmark|revise))?$/.exec(pathname);
      if (!target) return send(res,404,{error:'找不到操作'});
      const [,projectId,mode,taskId,action]=target;
      if (taskId && mode!=='tasks') return send(res,404,{error:'找不到操作'});
      if (mode==='settings') output=db.settings(projectId,input);
      else if (mode==='refs') output=db.addReference(projectId,input);
      else if (!taskId) output=db.addTask(projectId,input);
      else {
        if (action==='dispatch') {
          const {task}=db.detail(projectId,taskId);
          requireRoles(projectId,[roleFor(task,'build',1),...(task.qa?['qa']:[])]);
          db.dispatch(projectId,taskId);
        }
        if (action==='annotate' || action==='revise'){
          const run=db.acceptanceRun(projectId,taskId,input.revision);
          if(!run)throw new Error('找不到当前版本的交付');
          const {task}=db.detail(projectId,taskId);
          const artifact=await artifactBytes(data,task,run);
          if(action==='annotate'){
            if(task.kind==='text' && input.anchor?.line>artifact.toString('utf8').split('\n').length)
              throw new Error('选中的行超出交付内容');
            db.annotate(projectId,taskId,input.revision,input.anchor,input.comment);
          }else{
            requireRoles(projectId,[roleFor(task,'build',1),...(task.qa?['qa']:[])]);
            db.revise(projectId,taskId,input.revision,input.feedback);
          }
        }
        if (action==='unmark')db.removeAnnotation(projectId,taskId,input.revision,input.mark);
        if (action==='accept') {
          const run=db.acceptanceRun(projectId,taskId,input.revision);
          if (!run) throw new Error('找不到当前版本的交付');
          const {task,runs}=db.detail(projectId,taskId);
          await artifactBytes(data,task,run);
          const built=runs.find(row=>row.id===run.id);
          if(built.godot) await godotBytes(data,projectId,built);
          if (db.acceptanceRun(projectId,taskId,input.revision)?.id!==run.id) throw new Error('交付已变化，请刷新后再验收');
          db.accept(projectId,taskId,input.revision);
        }
        if (action==='return') {
          if (!Number.isInteger(input.revision)) throw new Error('请选择待验收版本');
          db.returnTask(projectId,taskId,input.feedback,input.revision);
        }
        output=db.detail(projectId,taskId);
      }
    }
    send(res,200,output);
    runner.pump();
  } catch(error) {
    send(res,error.code==='ENOENT'?404:400,{error:error.message});
  }
});

server.on('error',error=>{console.error(error.message);process.exitCode=1});
server.listen(port,'127.0.0.1',()=>{
  try {
    owner=new DatabaseSync(path.join(data,'instance.sqlite'));
    try {
      owner.exec('PRAGMA busy_timeout=750; BEGIN EXCLUSIVE');
    } catch {
      throw new Error('已有工作台在使用此数据目录。');
    }
    db=openStudio(path.join(data,'studio.sqlite'));
    db.recover();
    agents=createAgents(db,binaries,workbuddyHome);
    runner=createRunner({data,db,agents});
    const temp=runtimeFile+'.'+instance;
    writeFileSync(temp,JSON.stringify({instance,pid:process.pid,port:server.address().port,token:stopToken,log:process.env.STUDIO_LAUNCH_LOG}),{mode:0o600,flag:'wx'});
    renameSync(temp,runtimeFile);
    runtimeWritten=true;
    runner.pump();
    console.log('游戏制作工作台 http://127.0.0.1:'+server.address().port+'/');
  } catch(error) {
    console.error(error.message);
    process.exitCode=1;
    db?.close();
    if(runtimeWritten) rmSync(runtimeFile,{force:true});
    owner?.close();
    server.close();
  }
});
async function shutdown() {
  if(closing) return;
  closing=true;
  shutdownSignal.abort();
  const httpClosed=new Promise(resolve=>server.close(resolve));
  await runner?.stop();
  await httpClosed;
  db?.close();
  if(runtimeWritten) rmSync(runtimeFile,{force:true});
  owner?.close();
}
for (const signal of ['SIGINT','SIGTERM']) process.on(signal,shutdown);
