import { normalizeSteps, planSchema, routeInstructions } from './route.mjs';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { godotBinding, runGodot } from './godot.mjs';

const execute = promisify(execFile);
const maxBytes = 2_000_000;
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');

export async function findCodex() {
  if (process.platform==='win32') {
    // Windows App Execution Aliases may be visible to where.exe but not executable, or vice versa.
    for (const dir of (process.env.PATH??'').split(path.delimiter)) {
      if (!path.isAbsolute(dir)) continue;
      const file=path.join(dir,'codex.exe');
      try {
        if(!(await lstat(file)).isFile())continue;
        const {stdout}=await execute(file,['--version'],{windowsHide:true,timeout:4000});
        if(/codex/i.test(stdout))return file;
      } catch {}
    }
    return null;
  }
  try {
    const {stdout}=await execute('which',['codex'],{timeout:4000});
    return stdout.trim() || null;
  } catch { return null; }
}

export function locations(data,project,task,revision) {
  const root = path.join(data,'projects',project,task,'r'+revision);
  return {root,work:path.join(root,'work'),qa:path.join(root,'check'),evidence:path.join(root,'evidence')};
}
export const filename = kind => kind === 'html' ? 'playable.html' : 'delivery.txt';

async function boundedFile(file,root,size=maxBytes) {
  const stat = await lstat(file);
  if (!stat.isFile() || !stat.size || stat.size > size) throw new Error('需要普通文件，且大小不可超过 '+size+' 字节');
  if (path.relative(await realpath(root),await realpath(file)) !== path.basename(file)) throw new Error('文件不在预期目录');
  const bytes = await readFile(file);
  if (bytes.length > size) throw new Error('交付文件过大');
  return bytes;
}
export async function artifactBytes(data,task,run) {
  const dir = locations(data,task.project,task.id,run.revision).evidence;
  const bytes = await boundedFile(path.join(dir,filename(task.kind)),dir);
  if (sha(bytes) !== run.sha) throw new Error('交付文件与运行记录的哈希不一致');
  return bytes;
}
export const logPath = (data,project,run) => path.join(locations(data,project,run.task,run.revision).evidence,run.id+'.log');

export async function godotBytes(data,project,run) {
  if (!run.godot) throw new Error('本次运行没有 Godot 报告');
  const dir=locations(data,project,run.task,run.revision).evidence;
  const bytes=await boundedFile(path.join(dir,'godot.json'),dir,16_000_000);
  if (sha(bytes)!==run.godot.sha) throw new Error('Godot 报告与归档哈希不一致');
  return bytes;
}

function invoke(bin,cwd,args,prompt,append,signal) {
  return new Promise((resolve,reject) => {
    const child = spawn(bin,args,{cwd,windowsHide:true,stdio:['pipe','pipe','pipe']});
    let interruption,configProblem;
    function stop(reason) {
      if (child.exitCode!==null || child.signalCode!==null) return;
      interruption=reason;
      if (process.platform==='win32' && child.pid)
        execute('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:4000}).catch(()=>child.kill());
      else child.kill();
    }
    const abort = () => stop('工作台停止，任务可重新派单');
    signal.addEventListener('abort',abort,{once:true});
    if (signal.aborted) abort();
    const timeout = setTimeout(() => stop('Codex CLI 运行超时（10 分钟）'),600_000);
    let pending = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk => {
      pending += chunk;
      for (let i = pending.indexOf('\n'); i >= 0; i = pending.indexOf('\n')) {
        const line = pending.slice(0,i);
        pending = pending.slice(i+1);
        try {
          const event = JSON.parse(line);
          const item = event.item;
          if (event.type === 'thread.started') append('Codex 会话已连接');
          if (event.type === 'item.completed' && item?.type === 'agent_message') append(item.text);
          if (event.type === 'item.completed' && item?.type === 'command_execution') append('本地命令退出码 '+item.exit_code);
          if (event.type === 'item.completed' && item?.type === 'file_change') append('工作区文件已更新');
          if (event.type === 'turn.failed' || event.type === 'error') append(event.error?.message ?? event.message ?? 'Codex 返回错误');
        } catch {}
      }
      if (pending.length > 1_000_000) pending = '';
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',chunk => {
      const retry=/Reconnecting\.\.\.\s+(\d+\/\d+)/.exec(chunk);
      if (retry) append('Codex 正在重连模型 '+retry[1]);
      else if (/failed to (?:initialize|setup) (?:the )?sandbox/i.test(chunk)) append('Codex 无法初始化本地沙箱。');
      else if (/Could not find home directory|failed to (?:load|create).*config|access is denied/i.test(chunk)) {
        configProblem='Codex CLI 无法访问当前用户配置，请在本机用户环境启动工作台。';
        append(configProblem);
      } else if (/authentication required|not logged in/i.test(chunk) && !/plugin/i.test(chunk)) {
        configProblem='Codex CLI 需要重新登录或检查本机模型配置。';
        append(configProblem);
      }
    });
    const cleanup=()=>{clearTimeout(timeout);signal.removeEventListener('abort',abort)};
    child.on('error',error => {cleanup();reject(error)});
    child.on('close',code => {
      cleanup();
      if (interruption) reject(new Error(interruption));
      else if (code === 0) resolve();
      else reject(new Error(configProblem??'Codex CLI 退出码 '+code+'，可在运行记录查看详情。'));
    });
    child.stdin.on('error',() => {});
    child.stdin.end(prompt,'utf8');
  });
}

export function createRunner({data,db,bin,invokeCli=invoke,executeGodot=runGodot}) {
  const active = new Map();
  const controller = new AbortController();
  let stopped = false;
  const pump = () => {
    if (stopped || !bin) return;
    while (active.size < 2) {
      const slot=active.has(1)?2:1;
      const run = db.nextRun(slot);
      if (!run) return;
      const completion=executeRun(run).then(result => db.finish(run.id,result),error => db.finish(run.id,{ok:false,summary:error.message}))
        .catch(error => db.finish(run.id,{ok:false,summary:'保存任务结果失败：'+error.message}))
        .finally(() => {active.delete(slot);pump();});
      active.set(slot,completion);
    }
  };
  async function executeRun(run) {
    const dirs = locations(data,run.project,run.task,run.revision);
    const qa = run.phase === 'qa';
    const cwd = qa ? dirs.qa : dirs.work;
    await Promise.all([mkdir(cwd,{recursive:true}),mkdir(dirs.evidence,{recursive:true})]);
    const log = logPath(data,run.project,run);
    const file = filename(run.kind);
    const resultPath = path.join(dirs.evidence,run.id+'.json');
    const evidenceFile = path.join(dirs.evidence,file);
    const planning = run.operation==='plan';
    const responseSchema = planning ? planSchema : qa
      ? {type:'object',properties:{passed:{type:'boolean'},summary:{type:'string'}},required:['passed','summary'],additionalProperties:false}
      : {type:'object',properties:{summary:{type:'string'}},required:['summary'],additionalProperties:false};
    const schema = path.join(dirs.evidence,run.id+'.schema.json');
    await writeFile(schema,JSON.stringify(responseSchema),{flag:'wx'});
    let startSha,engineEvidence;
    const common = [
      '这是本地游戏工作台任务。仅在当前工作目录内执行。禁止操作 Git、读取密钥、访问外网、修改宿主以及发布。',
      '标题：'+run.title,'需求：'+run.brief,'验收标准：'+run.checkText,
      run.feedback && '上一轮反馈：'+run.feedback
    ].filter(Boolean);
    if(run.route) common.push(...routeInstructions(run));
    if(run.routeSteps){
      await writeFile(path.join(cwd,'approved-steps.json'),run.routeSteps,{flag:'wx'});
      common.push('生效的任务清单是 approved-steps.json。请以该清单和本次任务要求为准，参考原始拆解中的共同约定。');
    }
    if (qa) {
      const task = db.detail(run.project,run.task);
      const build = task.runs.find(row=>row.phase === 'build' && row.revision === run.revision && row.status === 'passed');
      if (!build) throw new Error('未找到待验交付');
      const bytes = await artifactBytes(data,task.task,build);
      if (build.godot) engineEvidence=await godotBytes(data,run.project,build);
      startSha = sha(bytes);
      await writeFile(path.join(cwd,file),bytes,{flag:'wx'});
      common.push('你是独立验收者。在当前目录读取 '+file+'，按条件实际验证。仅可读，分别记录已验证和未验证内容。达不到关键条件时 passed=false。');
    } else {
      if (run.revision > 1) {
        const previous = db.detail(run.project,run.task).runs.find(row=>row.phase==='build' && row.status==='passed' && row.revision<run.revision);
        if (previous) {
          const bytes = await artifactBytes(data,{id:run.task,project:run.project,kind:run.kind},previous);
          await writeFile(path.join(cwd,'previous-'+file),bytes,{flag:'wx'});
          common.push('可参考当前目录中的 previous-'+file+'，新交付写到指定文件。');
        }
      }
      if(!planning)common.push(run.kind === 'html'
        ? '交付 playable.html，单文件、内联 CSS/JS、无外部依赖。实际验证关键操作。'
        : '交付 UTF-8 的 delivery.txt。完整回答任务，提供可检查的结果。');
    }
    for (const dep of run.needs) {
      const prior = db.detail(run.project,dep.id);
      const artifact = prior.runs.find(row=>row.phase==='build' && row.status==='passed' && row.revision===prior.task.revision);
      if (!artifact || prior.task.status!=='done') throw new Error('缺少已验收的前置交付 T-'+dep.number);
      const name = 'task-'+dep.number+'-'+filename(prior.task.kind);
      await writeFile(path.join(cwd,name),await artifactBytes(data,prior.task,artifact),{flag:'wx'});
      common.push('前置交付：'+name+' · '+prior.task.title+' · V'+prior.task.revision+' · SHA256 '+artifact.sha);
    }
    let logs = Promise.resolve();
    let recorded = 0;
    const append = message => {
      if (!message || recorded >= 100_000) return;
      const entry = new Date().toISOString()+' '+String(message).slice(0,4000)+'\n';
      recorded += entry.length;
      logs = logs.then(() => appendFile(log,entry,'utf8')).catch(()=>{});
    };
    append(qa ? '开始独立验证交付快照' : '开始生产交付');
    const args = ['-a','never','exec','--skip-git-repo-check','--sandbox',qa||planning?'read-only':'workspace-write','--json','--output-schema',schema,'-o',resultPath,'-'];
    try {
      if (!qa) {
        const binding=await godotBinding(data,run.project,run.task);
        if (binding) {
          append('开始运行 Godot 副本的 '+binding.scripts.length+' 个检查脚本');
          const report=await executeGodot(binding,run,dirs.evidence,controller.signal);
          engineEvidence=Buffer.from(JSON.stringify(report,null,2)+'\n');
          await writeFile(path.join(dirs.evidence,'godot.json'),engineEvidence,{flag:'wx'});
          db.recordGodot(run.id,sha(engineEvidence),report);
          if (!report.passed) throw new Error(report.error);
          append('Godot 检查通过，共 '+report.checks+' 项断言');
        }
      }
      if(engineEvidence) {
        await writeFile(path.join(cwd,'godot.json'),engineEvidence,{flag:'wx'});
        common.push('本版本已在工程副本运行 Godot。请读取 godot.json，逐项核对脚本、退出码、断言摘要与检查范围。说明需要人工试玩的部分。');
      }
      await invokeCli(bin,cwd,args,common.join('\n'),append,controller.signal);
      if (engineEvidence) {
        const received=await boundedFile(path.join(cwd,'godot.json'),cwd,16_000_000);
        if (!received.equals(engineEvidence)) throw new Error('任务会话修改了引擎报告，请重新派单');
      }
      const result = JSON.parse(await readFile(resultPath,'utf8'));
      if (typeof result.summary !== 'string' || !result.summary.trim()) throw new Error('执行结果缺少摘要');
      if (qa) {
        const snapshot = await boundedFile(path.join(cwd,file),cwd);
        const current = await boundedFile(evidenceFile,dirs.evidence);
        if (sha(snapshot) !== startSha || sha(current) !== startSha) throw new Error('独立 QA 前后的文件哈希不一致');
        return {ok:result.passed===true,qaRejected:result.passed===false,summary:result.summary,artifact:{sha:startSha,bytes:current.length}};
      }
      const steps=planning?normalizeSteps(result.steps):undefined;
      if (planning) {
        const plan=steps.map((step,i)=>(i+1)+'. '+step.title+'\n'+step.brief+'\n验收：'+step.check).join('\n\n');
        await writeFile(path.join(cwd,file),result.summary+'\n\n'+plan,{flag:'wx'});
      }
      const bytes = await boundedFile(path.join(cwd,file),cwd);
      if (run.kind === 'html' && !/<(?:html|!doctype)\b/i.test(bytes.toString('utf8'))) throw new Error('交付文件不是完整 HTML');
      await writeFile(evidenceFile,bytes,{flag:'wx'});
      const published = await boundedFile(evidenceFile,dirs.evidence);
      if (sha(bytes) !== sha(published)) throw new Error('发布时文件发生变化');
      return {ok:true,summary:result.summary,steps,artifact:{sha:sha(bytes),bytes:bytes.length}};
    } catch(error) {
      append(error.message);
      throw error;
    } finally {
      await logs;
    }
  }
  async function stop() {
    stopped=true;
    controller.abort();
    await Promise.allSettled(active.values());
  }
  return {pump,stop};
}
