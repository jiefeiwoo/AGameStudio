import { cliEnv } from './agents.mjs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const hash = buffer => createHash('sha256').update(buffer).digest('hex');

function assertionSummary(stdout) {
  const found=[];
  for(const line of stdout.split(/\r?\n/)){
    const plain=/^.+?:\s*(\d+) checks?;\s*(\d+) failures?\s*$/i.exec(line);
    if(plain) found.push({checks:Number(plain[1]),failures:Number(plain[2])});
    const structured=/^[^:{}]+:\s*(\{.*\})\s*$/.exec(line);
    if(!structured) continue;
    let value;
    try { value=JSON.parse(structured[1]); } catch { continue; }
    if (!Object.hasOwn(value,'checks') || !Object.hasOwn(value,'failures')) continue;
    found.push({checks:value.checks,failures:Array.isArray(value.failures)?value.failures.length:value.failures});
  }
  const [result]=found;
  if(found.length!==1 || !Number.isSafeInteger(result.checks) || result.checks<0 ||
      !Number.isSafeInteger(result.failures) || result.failures<0) return {};
  return result;
}

// Only the local operator can register a copy and choose its test scripts.
export async function godotBinding(data, project, task) {
  let source;
  try { source = await readFile(path.join(data,'godot',project+'.json'),'utf8'); }
  catch (error) { if (error.code==='ENOENT') return null; throw error; }
  const profile = JSON.parse(source);
  const scripts = profile.tasks[task];
  if (scripts === undefined) return null;
  if (!Array.isArray(scripts) || !scripts.length || scripts.length>12 ||
      scripts.some(item=>typeof item!=='string' || !/^tests\/(?:[\w-]+\/)*[\w-]+\.gd$/.test(item)) ||
      new Set(scripts).size!==scripts.length) throw new Error('Godot 检查脚本配置无效');
  if (!path.isAbsolute(profile.engine) || !path.isAbsolute(profile.copy)) throw new Error('请填写引擎与副本的绝对路径');
  return {engine:profile.engine,copy:profile.copy,scripts};
}

export async function runGodot(binding, run, dir, signal, executeFile=execute) {
  const report = {project:run.project,task:run.task,revision:run.revision,copy:binding.copy,
    engine:binding.engine,started:new Date().toISOString(),version:null,projectFileSha256:null,
    scripts:[],checks:0,passed:false};
  try {
    const copy = await realpath(binding.copy);
    const owner = await readFile(path.join(copy,'.studio-qa-copy'),'utf8');
    if (owner.trim()!==run.project) throw new Error('副本标记与当前项目不符');
    const profile = path.join(dir,'user-data');
    await mkdir(profile,{recursive:true});
    const options = {cwd:copy,windowsHide:true,signal,timeout:120000,killSignal:'SIGKILL',maxBuffer:64*1024,
      env:{...cliEnv(),APPDATA:profile,XDG_DATA_HOME:profile}};
    report.version=(await executeFile(binding.engine,['--version'],options)).stdout.trim();
    report.projectFileSha256=hash(await readFile(path.join(copy,'project.godot')));
    for (const script of binding.scripts) {
      const file=await realpath(path.join(copy,script));
      if (path.relative(copy,file).split(path.sep).join('/')!==script) throw new Error('脚本不在副本指定位置');
      const args=['--headless','--path',copy,'--script','res://'+script];
      const result={file:script,sha256:hash(await readFile(file)),args,exitCode:null,passed:false};
      report.scripts.push(result);
      let output;
      try {
        output=await executeFile(binding.engine,args,options);
        result.exitCode=0;
      } catch(error) {
        output=error;
        result.error=error.message.slice(0,600);
        result.exitCode=Number.isInteger(error.code)?error.code:null;
      }
      result.stdout=String(output.stdout??'');
      result.stderr=String(output.stderr??'');
      Object.assign(result,assertionSummary(result.stdout));
      report.checks+=result.checks??0;
      result.passed=result.exitCode===0 && result.checks>0 && result.failures===0 &&
        !/^\s*(?:SCRIPT ERROR|ERROR):/im.test(result.stderr+'\n'+result.stdout);
      if (!result.passed) throw new Error(script+' 未通过，详见输出与断言汇总');
    }
    report.passed=true;
  } catch(error) { report.error=error.message; }
  report.ended=new Date().toISOString();
  return report;
}
