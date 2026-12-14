import {execFile} from 'node:child_process';
import {access,stat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {promisify} from 'node:util';
import path from 'node:path';
import {homedir} from 'node:os';

const exec=promisify(execFile);
export const roles=['plan','work','work2','merge','qa'];
export const routingFor=id=>Object.fromEntries(roles.map(role=>[role,id]));
export function roleFor(task,phase,slot){
  if(phase==='qa')return 'qa';
  if(task.operation==='merge'||task.operation==='plan')return task.operation;
  return task.route && slot===2?'work2':'work';
}
const cliTypes={
  codex:{name:'Codex',hint:'终端运行 codex 登录。支持在任务目录中制作和验证文件。'},
  claude:{name:'Claude Code',hint:'在终端运行 claude 并完成登录。使用结构化文本交付。'},
  workbuddy:{name:'WorkBuddy',hint:'使用桌面版内置 CLI。自定义安装目录可设置 STUDIO_WORKBUDDY_HOME 后重启。'},
  codebuddy:{name:'CodeBuddy',hint:'终端运行 codebuddy 完成登录。支持 npm 安装的腾讯 CLI。'},
  'minimax-cli':{name:'MiniMax',hint:'通过 CodeBuddy 的 --model 调用，使用该 CLI 当前账号的模型额度。'}
};
const apiTypes={
  'minimax-api':{name:'MiniMax',model:'MiniMax-M2.7',env:'STUDIO_MINIMAX_API_KEY',url:'https://api.minimaxi.com/v1/chat/completions'},
  'openai-api':{name:'OpenAI',model:'gpt-5-mini',env:'STUDIO_OPENAI_API_KEY',url:'https://api.openai.com/v1/responses'},
  'anthropic-api':{name:'Anthropic',model:'claude-sonnet-4-6',env:'STUDIO_ANTHROPIC_API_KEY',url:'https://api.anthropic.com/v1/messages'}
};
export const providerIds=[...Object.keys(cliTypes),...Object.keys(apiTypes)];

// Only curated binary names and package entrypoints are executable. The web client
// supplies an ID, never a command line. Windows npm shims are resolved without cmd.exe.
function candidates(id,workbuddyHome){
  const win=process.platform==='win32';
  const roots=(process.env.PATH??'').split(path.delimiter).map(s=>s.replace(/^"|"$/g,'')).filter(dir=>path.isAbsolute(dir));
  if(win&&process.env.APPDATA)roots.push(path.join(process.env.APPDATA,'npm'));
  roots.push(path.join(homedir(),'.local','bin'));
  const list=[];
  function native(file){list.push({bin:file,args:[]})}
  function script(file){list.push({bin:process.execPath,args:[file]})}
  for(const dir of new Set(roots)){
    native(path.join(dir,id+(win?'.exe':'')));
    if(!win)continue;
    const modules=path.join(dir,'node_modules');
    if(id==='claude'){
      native(path.join(modules,'@anthropic-ai','claude-code','bin','claude.exe'));
      script(path.join(modules,'@anthropic-ai','claude-code','cli.js'));
    }
    if(id==='codebuddy')script(path.join(modules,'@tencent-ai','codebuddy-code','bin','codebuddy'));
    if(id==='codex')script(path.join(modules,'@openai','codex','bin','codex.js'));
  }
  if(id==='workbuddy'){
    const homes=[process.env.STUDIO_WORKBUDDY_HOME,workbuddyHome,
      process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'Programs','WorkBuddy'),
      process.env.ProgramFiles&&path.join(process.env.ProgramFiles,'WorkBuddy'),
      '/Applications/WorkBuddy.app/Contents'];
    for(const dir of homes.filter(d=>d&&path.isAbsolute(d))){
      script(path.join(dir,win?'resources':'Resources','app.asar.unpacked','cli','dist','codebuddy-lite-wb.mjs'));
    }
  }
  return list;
}
export function cliEnv(){
  const env={...process.env};
  const privateNames=Object.values(apiTypes).map(info=>info.env);
  for(const key of Object.keys(env)){
    if(privateNames.includes(key.toUpperCase()))delete env[key];
  }
  return env;
}
async function installedWorkBuddy(){
  if(process.platform!=='win32'||!process.env.SystemRoot)return;
  const reg=path.join(process.env.SystemRoot,'System32','reg.exe');
  const key='Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\BFD312E9-1019-4F57-9F44-F86246833B50';
  for(const hive of ['HKCU','HKLM']){
    try{
      const {stdout}=await exec(reg,['query',hive+'\\'+key,'/v','DisplayIcon'],{windowsHide:true,timeout:900,env:cliEnv()});
      const file=stdout.match(/REG_SZ\s+"?([^"\r\n]+\\WorkBuddy\.exe)"?/i)?.[1];
      if(file&&path.isAbsolute(file))return path.dirname(file);
    }catch{ /* Other installers use PATH or a standard application directory. */ }
  }
}
async function probe(id,home){
  const deadline=Date.now()+9000;
  if(id==='workbuddy'&&!home&&!process.env.STUDIO_WORKBUDDY_HOME)home=await installedWorkBuddy();
  for(const file of candidates(id,home)){
    if(Date.now()>=deadline)break;
    const target=file.args[0]??file.bin;
    try{
      if(!(await stat(target)).isFile())continue;
      await access(target,constants.X_OK);
      const read=flag=>exec(file.bin,[...file.args,flag],{windowsHide:true,timeout:Math.max(1,Math.min(5000,deadline-Date.now())),env:cliEnv(),maxBuffer:500_000});
      const {stdout}=await read('--version');
      const version=stdout.match(/\d+\.\d+\.\d+/)?.[0];
      if(!version)continue;
      let models=[];
      if(id!=='codex'){
        const help=(await read('--help')).stdout;
        if(!['--print','--output-format','--no-session-persistence','--tools','--strict-mcp-config','--permission-mode'].every(f=>help.includes(f)))continue;
        models=help.split('\n').find(line=>line.includes('--model <model>'))?.match(/minimax-m[\w.-]+/gi)??[];
      }
      return {...file,version,models};
    }catch{ /* Continue to the next installed package or native binary. */ }
  }
}
export async function discover(home){
  const ids=['codex','claude','workbuddy','codebuddy'];
  const entries=await Promise.all(ids.map(async id=>[id,await probe(id,home)]));
  const found=new Map(entries.filter(([,cli])=>cli));
  const buddy=found.get('codebuddy');
  if(buddy?.models.length){
    const model=buddy.models.find(m=>m==='minimax-m3')??buddy.models[0];
    found.set('minimax-cli',{...buddy,model});
  }
  return found;
}

export function createAgents(db,initial,home){
  let binaries=initial,scanning;
  const sessions=new Map(),checks=new Map(),testing=new Set();
  function resolve(id){
    if(!providerIds.includes(id))return;
    const cli=binaries.get(id);
    if(cli)return {...cli,id,name:cliTypes[id].name,kind:'cli'};
    if(!Object.hasOwn(apiTypes,id))return;
    const base=apiTypes[id];
    const saved=db.clientConfig(id);
    const key=sessions.get(id)||process.env[base.env];
    if(!key)return;
    const url=id==='minimax-api'&&saved.region==='global'?'https://api.minimax.io/v1/chat/completions':base.url;
    return {kind:'api',id,name:base.name,model:saved.model||base.model,key,url};
  }
  function active(id){
    if(providerIds.includes(id)&&db.clientConfig(id).enabled)return resolve(id);
  }
  function list(){
    return providerIds.map(id=>{
      const saved=db.clientConfig(id);
      const client=resolve(id);
      const api=apiTypes[id];
      const info=api??cliTypes[id];
      const name=info.name;
      return {id,name,kind:api?'api':'cli',hint:info.hint,env:api?.env,
        enabled:Boolean(saved.enabled),available:Boolean(client),version:client?.version,
        model:client?.model??saved.model??api?.model,region:saved.region??'cn',
        keySource:api&&client?(sessions.has(id)?'session':'env'):undefined,
        check:checks.get(id),testing:testing.has(id)};
    });
  }
  function configure(input){
    const {id,enabled}=input;
    if(!providerIds.includes(id)||typeof enabled!=='boolean')throw new Error('请选择有效的接入方式');
    if(testing.has(id))throw new Error('正在测试连接，请稍后再试');
    const config={...db.clientConfig(id),enabled};
    if(Object.hasOwn(apiTypes,id)){
      if(input.model!==undefined){
        if(typeof input.model!=='string'||!/^[a-zA-Z0-9._:-]{1,100}$/.test(input.model))throw new Error('请填写有效的模型 ID');
        if(input.model===input.key||/^sk-/i.test(input.model))throw new Error('请将密钥填入 API Key 栏');
        config.model=input.model;
      }
      if(input.region!==undefined){
        if(id!=='minimax-api'||!['cn','global'].includes(input.region))throw new Error('请选择服务区域');
        if(input.region!==(config.region??'cn') && resolve(id) && !input.key)throw new Error('切换服务区域时，请重新输入对应区域的 API Key');
        config.region=input.region;
      }
      if(input.key!==undefined && (typeof input.key!=='string'||!/^\S{8,1024}$/.test(input.key)))throw new Error('请检查 API Key，不能包含空格');
    }else if(input.key!==undefined)throw new Error('CLI 使用本机登录');
    if(enabled && !input.key && !resolve(id))throw new Error('请先完成配置或重新检测本机 CLI');
    if(input.forget&&enabled)throw new Error('请先停用该接入');
    db.saveClient(id,config);
    if(input.key)sessions.set(id,input.key);
    if(input.forget)sessions.delete(id);
    checks.delete(id);
  }
  async function test(id,verify){
    const client=resolve(id);
    if(!client)throw new Error('请先配置接入');
    if(testing.has(id))throw new Error('正在测试连接');
    testing.add(id);
    try{
      await verify(client);
      checks.set(id,{ok:true,message:'模型已响应'});
    }catch(error){
      checks.set(id,{ok:false,message:diagnostic(error.message)});
    }finally{testing.delete(id)}
    return checks.get(id);
  }
  function scan(){
    if(!scanning)scanning=discover(home).then(next=>{
      binaries=next;
      for(const id of Object.keys(cliTypes))checks.delete(id);
    }).finally(()=>{scanning=null});
    return scanning;
  }
  return {active,list,configure,scan,test};
}
export function diagnostic(message){
  if(/认证失败|401|403|unauthorized|login|log in|logged in|authenticat|API key|登录|密钥/i.test(message))return '认证失败，请检查本机登录、Key 或模型权限';
  if(/429|quota|rate.limit|余额|限流|额度不足/i.test(message))return '额度不足或请求过于频繁';
  if(/timeout|timed out|超时|abort/i.test(message))return '连接超时，请检查网络和模型配置';
  if(/network|fetch failed|ECONN|ENOTFOUND|网络|连接失败/i.test(message))return '网络连接失败，请检查服务地址和网络';
  if(/model|404|模型 ID/i.test(message))return '模型不可用，请检查模型 ID 和服务区域';
  return '未收到有效的结构化结果，请检查 CLI、模型与授权';
}

export function parseResponse(value){
  if(typeof value==='object'&&value!==null)return value;
  const raw=String(value??'').trim().replace(/^<think>[\s\S]*?<\/think>/i,'').trim();
  const json=raw.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
  try{return JSON.parse(json)}catch{throw new Error('未收到有效的 JSON 结果')}
}
export async function callApi(client,prompt,signal,request=fetch){
  const headers={'Content-Type':'application/json'};
  const body={model:client.model};
  if(client.id==='anthropic-api'){
    headers['x-api-key']=client.key;
    headers['anthropic-version']='2023-06-01';
    body.messages=[{role:'user',content:prompt}];
    body.max_tokens=16384;
  }else{
    headers.Authorization='Bearer '+client.key;
    if(client.id==='openai-api'){
      body.input=prompt;
      body.store=false;
      body.max_output_tokens=16384;
    }else{
      body.messages=[{role:'user',content:prompt}];
      body.max_tokens=16384;
    }
  }
  const response=await request(client.url,{method:'POST',headers,body:JSON.stringify(body),signal,redirect:'error'});
  if(!response.ok)throw new Error('HTTP '+response.status);
  const json=await response.json();
  const text=json.output?.flatMap(item=>item.content??[]).find(item=>item.type==='output_text')?.text
    ??json.content?.find(item=>item.type==='text')?.text??json.choices?.[0]?.message?.content;
  return parseResponse(text);
}
