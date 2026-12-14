import {roles,roleFor,routingFor,providerIds} from './agents.mjs';
import { agentName, normalizeSteps } from './route.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

export const stages = [
  ['concept','立项','确认核心体验与项目边界'],
  ['prototype','玩法原型','验证核心循环和关键规则'],
  ['slice','垂直切片','串起玩法、美术、音效和体验'],
  ['production','内容制作','完成系统与内容交付'],
  ['testing','测试打磨','验证平衡、性能和回归'],
  ['release','打包发布','核对构建与发布材料']
];

function value(input, max, optional = false) {
  if (optional && (input == null || input === '')) return '';
  if (typeof input !== 'string' || !input.trim() || input.trim().length > max)
    throw new Error('请填写 1–' + max + ' 字的文本');
  return input.trim();
}

export function openStudio(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
      auto INTEGER NOT NULL, created TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id),
      number INTEGER NOT NULL, title TEXT NOT NULL, brief TEXT NOT NULL, checkText TEXT NOT NULL,
      stage TEXT NOT NULL, kind TEXT NOT NULL, qa INTEGER NOT NULL,
      status TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, feedback TEXT NOT NULL DEFAULT '',
      created TEXT NOT NULL, updated TEXT NOT NULL, UNIQUE(project,number)
    );
    CREATE TABLE IF NOT EXISTS dependencies (
      task TEXT NOT NULL REFERENCES tasks(id), prior TEXT NOT NULL REFERENCES tasks(id),
      PRIMARY KEY(task,prior)
    );
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks(id), revision INTEGER NOT NULL,
      phase TEXT NOT NULL, status TEXT NOT NULL, started TEXT NOT NULL, ended TEXT,
      summary TEXT NOT NULL DEFAULT '', sha TEXT, bytes INTEGER
    );
    CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks(id),
      kind TEXT NOT NULL, message TEXT NOT NULL, at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS refs (
      id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), title TEXT NOT NULL,
      url TEXT NOT NULL, note TEXT NOT NULL, created TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tasks_by_project ON tasks(project, status, created);
    CREATE INDEX IF NOT EXISTS runs_by_task ON runs(task, started);
    CREATE TABLE IF NOT EXISTS routes (
      id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), title TEXT NOT NULL,
      goal TEXT NOT NULL, criteria TEXT NOT NULL, kind TEXT NOT NULL, stage TEXT NOT NULL,
      preview INTEGER NOT NULL, draft TEXT, launched INTEGER NOT NULL DEFAULT 0,
      created TEXT NOT NULL, base TEXT REFERENCES tasks(id)
    );
    CREATE TABLE IF NOT EXISTS route_tasks (
      task TEXT PRIMARY KEY REFERENCES tasks(id), route TEXT NOT NULL REFERENCES routes(id),
      operation TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS assignments (
      run TEXT PRIMARY KEY REFERENCES runs(id), agent TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS annotations (
      id TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks(id), revision INTEGER NOT NULL,
      anchor TEXT NOT NULL, comment TEXT NOT NULL, created TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS annotations_by_task ON annotations(task,revision);
    CREATE TABLE IF NOT EXISTS godot_checks (
      run TEXT PRIMARY KEY REFERENCES runs(id), sha TEXT NOT NULL,
      passed INTEGER NOT NULL, checks INTEGER NOT NULL, scripts INTEGER NOT NULL
    );
  `);
  const firstSetup=!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='clients'").get();
  db.exec(`
    CREATE TABLE IF NOT EXISTS clients(id TEXT PRIMARY KEY, config TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS project_agents(project TEXT PRIMARY KEY REFERENCES projects(id), routing TEXT NOT NULL);
  `);
  if(!db.prepare("PRAGMA table_info(assignments)").all().some(c=>c.name==='provider')){
    db.exec("ALTER TABLE assignments ADD COLUMN provider TEXT DEFAULT 'codex'");
  }
  if(!db.prepare("PRAGMA table_info(assignments)").all().some(c=>c.name==='model')){
    db.exec("ALTER TABLE assignments ADD COLUMN model TEXT");
  }
  if(firstSetup&&db.prepare('SELECT 1 FROM projects LIMIT 1').get()){
    db.prepare('INSERT INTO clients VALUES(?,?)').run('codex',JSON.stringify({enabled:true}));
  }
  const query = (sql,...args) => db.prepare(sql).get(...args);
  const all = (sql,...args) => db.prepare(sql).all(...args);
  const runSql = (sql,...args) => db.prepare(sql).run(...args);
  const time = () => new Date().toISOString();

  function transact(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function getProject(id) {
    const row = query('SELECT * FROM projects WHERE id=?',id);
    if (!row) throw new Error('找不到项目');
    return row;
  }
  function routing(project){
    const saved=query('SELECT routing FROM project_agents WHERE project=?',project);
    return saved?JSON.parse(saved.routing):routingFor('codex');
  }
  function saveRouting(project,choices){
    getProject(project);
    if(!choices||roles.some(role=>!providerIds.includes(choices[role])))throw new Error('请为每个岗位选择执行端');
    const saved=Object.fromEntries(roles.map(role=>[role,choices[role]]));
    runSql('INSERT OR REPLACE INTO project_agents VALUES(?,?)',project,JSON.stringify(saved));
    return saved;
  }
  function getTask(project,id) {
    const row = query('SELECT * FROM tasks WHERE project=? AND id=?',project,id);
    if (!row) throw new Error('找不到本项目的任务');
    return row;
  }
  const dependencies = id => all(
    'SELECT t.id,t.number,t.title,t.status FROM dependencies d JOIN tasks t ON t.id=d.prior WHERE d.task=? ORDER BY t.number',id
  );
  const set = (id,status) => runSql('UPDATE tasks SET status=?,updated=? WHERE id=?',status,time(),id);
  const note = (id,kind,message) => runSql('INSERT INTO activity(task,kind,message,at) VALUES(?,?,?,?)',id,kind,message,time());
  function withNeeds(row) {
    const needs = dependencies(row.id);
    const waiting = needs.some(dep => dep.status !== 'done');
    return {...row,needs,status:row.status === 'ready' && waiting ? 'blocked' : row.status};
  }

  function insertTask(project,input) {
    getProject(project);
    const id = randomUUID();
    const number = query('SELECT coalesce(max(number),0)+1 AS n FROM tasks WHERE project=?',project).n;
    const stage = input.stage;
    if (!stages.some(([key]) => key === stage) || !['html','text'].includes(input.kind)) throw new Error('请选择制作阶段和交付形式');
    if (input.needs != null && (!Array.isArray(input.needs) || input.needs.length > 20)) throw new Error('请选择最多 20 项前置依赖');
    const needs = [...new Set(input.needs ?? [])];
    if (needs.some(prior => typeof prior !== 'string' || !query('SELECT id FROM tasks WHERE id=? AND project=?',prior,project)))
      throw new Error('前置任务必须属于同一项目');
    const at = time();
    runSql(`INSERT INTO tasks(id,project,number,title,brief,checkText,stage,kind,qa,status,created,updated)
      VALUES(?,?,?,?,?,?,?,?,?,'ready',?,?)`,id,project,number,value(input.title,100),value(input.brief,4500),value(input.check,2000),stage,input.kind,Number(input.qa !== false),at,at);
    for (const prior of needs) runSql('INSERT INTO dependencies VALUES(?,?)',id,prior);
    note(id,'created','创建任务');
    return withNeeds(getTask(project,id));
  }
  function getRoute(project,id) {
    const route=query('SELECT * FROM routes WHERE project=? AND id=?',project,id);
    if(!route)throw new Error('找不到本项目的路线');
    return route;
  }
  function insertRouteTask(route,operation,input) {
    const task=insertTask(route.project,{...input,stage:route.stage,qa:operation==='merge'});
    runSql('INSERT INTO route_tasks VALUES(?,?,?)',task.id,route.id,operation);
    return task.id;
  }
  function launch(route,steps) {
    const normalized=normalizeSteps(steps);
    const planner=query("SELECT task FROM route_tasks WHERE route=? AND operation='plan'",route.id);
    const inputs=[route.base,planner?.task].filter(Boolean);
    const ids=[];
    for(const step of normalized) {
      ids.push(insertRouteTask(route,'work',{...step,needs:[...inputs,...step.needs.map(i=>ids[i-1])]}));
    }
    insertRouteTask(route,'merge',{title:'合并交付 · '+route.title,brief:route.goal,check:route.criteria,
      kind:route.kind,needs:[...ids,...(route.base?[route.base]:[])]});
    runSql('UPDATE routes SET launched=1,draft=? WHERE id=?',JSON.stringify(normalized),route.id);
  }
  function annotations(id) {
    return all('SELECT * FROM annotations WHERE task=? ORDER BY rowid',id).map(row=>({...row,anchor:JSON.parse(row.anchor)}));
  }
  function reviewable(project,id,revision) {
    const t=getTask(project,id);
    if(t.revision!==revision || t.status!=='review')throw new Error('仅可标注待验收的当前版本，请刷新');
    return t;
  }
  function requeue(id,feedback,message) {
    runSql('UPDATE tasks SET revision=revision+1,feedback=? WHERE id=?',feedback,id);
    set(id,'queued');
    note(id,'revision',message+'\n'+feedback);
  }
  function enrich(task) {
    const route=query('SELECT route,operation FROM route_tasks WHERE task=?',task.id);
    const latest=query(`SELECT a.agent,a.provider,a.model,r.status AS runStatus,r.phase,r.summary FROM runs r
      LEFT JOIN assignments a ON a.run=r.id WHERE r.task=? AND r.revision=? ORDER BY r.rowid DESC LIMIT 1`,task.id,task.revision);
    return {...withNeeds(task),...route,agent:latest?.agent??null,provider:latest?.provider,model:latest?.model,
      qaFailed:latest?.phase==='qa' && latest.runStatus==='failed',
      issue:task.status==='failed'?latest?.summary.slice(0,350):undefined};
  }
  return {
    close: () => db.close(),
    recordGodot(run,sha,report) {
      runSql('INSERT INTO godot_checks VALUES(?,?,?,?,?)',run,sha,Number(report.passed),report.checks,report.scripts.length);
    },
    projects: () => all('SELECT * FROM projects ORDER BY created,id'),
    clientConfig(id){
      const row=query('SELECT config FROM clients WHERE id=?',id);
      return row?JSON.parse(row.config):{};
    },
    saveClient(id,{enabled,model,region}){
      runSql('INSERT OR REPLACE INTO clients VALUES(?,?)',id,JSON.stringify({enabled,model,region}));
    },
    routing,saveRouting,
    addProject(input,provider='codex') {
      const row = {id:randomUUID(),name:value(input.name,70),description:value(input.description,400,true),auto:input.auto === true ? 1 : 0,created:time()};
      return transact(()=>{
        runSql('INSERT INTO projects VALUES(?,?,?,?,?)',...Object.values(row));
        saveRouting(row.id,routingFor(provider));
        return row;
      });
    },
    settings(id,input) {
      getProject(id);
      if (typeof input.auto !== 'boolean') throw new Error('请选择派单方式');
      runSql('UPDATE projects SET auto=? WHERE id=?',Number(input.auto),id);
      return getProject(id);
    },
    view(id) {
      const project = getProject(id);
      const checks=all(`SELECT g.*,r.task FROM godot_checks g
        JOIN runs r ON r.id=g.run JOIN tasks t ON t.id=r.task
        WHERE t.project=? AND t.revision=r.revision`,id);
      const byTask=new Map(checks.map(row=>[row.task,row]));
      const tasks = all('SELECT * FROM tasks WHERE project=? ORDER BY number',id)
        .map(row=>({...enrich(row),godot:byTask.get(row.id)??null}));
      const refs = all('SELECT * FROM refs WHERE project=? ORDER BY created DESC',id);
      const routes=all('SELECT * FROM routes WHERE project=? ORDER BY rowid DESC',id)
        .map(r=>({...r,draft:r.draft?JSON.parse(r.draft):null}));
      return {project,tasks,refs,routes,routing:routing(id)};
    },
    addReference(project,input) {
      getProject(project);
      const title = value(input.title,100);
      const url = new URL(value(input.url,1500));
      if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || url.port)
        throw new Error('请填写 GitHub HTTPS 链接');
      const row = {id:randomUUID(),project,title,url:url.href,note:value(input.note,1800,true),created:time()};
      runSql('INSERT INTO refs VALUES(?,?,?,?,?,?)',...Object.values(row));
      return row;
    },
    addTask(project,input) {
      return transact(()=>insertTask(project,input));
    },
    addRoute(project,input) {
      return transact(()=>{
        getProject(project);
        const id=randomUUID();
        const title=value(input.title,70);
        const goal=value(input.goal,3500);
        const criteria=value(input.check,1800);
        const kind=input.kind;
        const stage=input.stage;
        if(!stages.some(([key])=>key===stage) || !['html','text'].includes(kind))throw new Error('请选择阶段与交付形式');
        const base=input.base || null;
        if(base && getTask(project,base).status!=='done')throw new Error('只可选取本项目已验收的底稿');
        runSql('INSERT INTO routes(id,project,title,goal,criteria,kind,stage,preview,created,base) VALUES(?,?,?,?,?,?,?,?,?,?)',
          id,project,title,goal,criteria,kind,stage,Number(input.preview===true),time(),base);
        const route=getRoute(project,id);
        if(input.steps!==undefined) launch(route,input.steps);
        else insertRouteTask(route,'plan',{title:'路线拆解 · '+title,brief:goal,check:criteria,kind:'text',needs:base?[base]:[]});
        return {id};
      });
    },
    launchRoute(project,id,steps) {
      return transact(()=>{
        const route=getRoute(project,id);
        if(!route.draft || route.launched)throw new Error('路线草案已变化，请刷新');
        launch(route,steps??JSON.parse(route.draft));
        return {id};
      });
    },
    annotate(project,id,revision,anchor,comment) {
      const task=reviewable(project,id,revision);
      const text=value(comment,450);
      const point=anchor??{};
      let position;
      if(task.kind==='html'){
        if(![point.x,point.y].every(n=>Number.isFinite(n)&&n>=0&&n<=1) ||
          ![point.width,point.height].every(n=>Number.isInteger(n)&&n>0&&n<=20000))
          throw new Error('请在预览上选择标注位置');
        position={x:point.x,y:point.y,width:point.width,height:point.height};
      }else{
        if(!Number.isInteger(point.line) || point.line<1 || point.line>2000000)throw new Error('请选择交付内容中的一行');
        position={line:point.line};
      }
      if(query('SELECT count(*) AS n FROM annotations WHERE task=? AND revision=?',id,revision).n>=20)
        throw new Error('本版最多保留 20 条标注');
      runSql('INSERT INTO annotations VALUES(?,?,?,?,?,?)',randomUUID(),id,revision,JSON.stringify(position),text,time());
    },
    removeAnnotation(project,id,revision,mark) {
      reviewable(project,id,revision);
      if(!runSql('DELETE FROM annotations WHERE task=? AND revision=? AND id=?',id,revision,mark).changes)
        throw new Error('标注已变化，请刷新');
    },
    revise(project,id,revision,feedback) {
      return transact(()=>{
        reviewable(project,id,revision);
        const marks=annotations(id).filter(m=>m.revision===revision);
        const message=value(feedback,1800,true);
        if(!marks.length && !message)throw new Error('请先留下标注或修改要求');
        const lines=marks.map(({anchor,comment},i)=>{
          const location=anchor.line?'第 '+anchor.line+' 行':
            '视口 '+anchor.width+'×'+anchor.height+'，距左 '+(anchor.x*100).toFixed(1)+'%，距顶 '+(anchor.y*100).toFixed(1)+'%';
          return (i+1)+'. '+location+'：'+comment;
        });
        requeue(id,[message,...lines].filter(Boolean).join('\n'),'按 '+marks.length+' 条标注和修改要求重新制作');
      });
    },
    detail(project,id) {
      const task = enrich(getTask(project,id));
      const runs=all('SELECT r.*,a.agent,a.provider,a.model FROM runs r LEFT JOIN assignments a ON a.run=r.id WHERE r.task=? ORDER BY r.rowid DESC',id);
      const checks=all('SELECT g.* FROM godot_checks g JOIN runs r ON r.id=g.run WHERE r.task=?',id);
      const byRun=new Map(checks.map(row=>[row.run,row]));
      return {task,annotations:annotations(id),runs:runs.map(run=>({...run,godot:byRun.get(run.id)??null})),activity:all('SELECT * FROM activity WHERE task=? ORDER BY id DESC',id)};
    },
    dispatch(project,id) {
      transact(() => {
        const task = withNeeds(getTask(project,id));
        if (task.status === 'blocked') throw new Error('请等待前置任务验收');
        if (!['ready','failed','returned'].includes(task.status)) throw new Error('任务当前无法派单');
        if (task.status !== 'ready') {
          const failure = task.status === 'failed' && query('SELECT summary FROM runs WHERE task=? ORDER BY started DESC,rowid DESC LIMIT 1',id)?.summary;
          runSql('UPDATE tasks SET revision=revision+1,feedback=? WHERE id=?',
            [...new Set([task.feedback,failure].filter(Boolean))].join('\n\n').slice(-24000),id);
        }
        set(id,'queued');
        note(id,'dispatch','已加入执行队列');
      });
    },
    nextRun(slot=1,resolve=id=>({id})) {
      return transact(() => {
        const candidates = all(`
          SELECT t.*,rt.operation,rt.route,ro.goal AS routeGoal,ro.kind AS routeKind,ro.draft AS routeSteps
          FROM tasks t JOIN projects p ON p.id=t.project
          LEFT JOIN route_tasks rt ON rt.task=t.id LEFT JOIN routes ro ON ro.id=rt.route
          WHERE (t.status IN ('queued','qa_queued') OR (t.status='ready' AND (p.auto=1 OR rt.task IS NOT NULL)))
          AND NOT EXISTS (SELECT 1 FROM dependencies d JOIN tasks q ON q.id=d.prior WHERE d.task=t.id AND q.status<>'done')
          AND NOT EXISTS (SELECT 1 FROM tasks busy LEFT JOIN route_tasks peer ON peer.task=busy.id
            WHERE busy.project=t.project AND busy.status IN ('building','checking')
            AND (rt.task IS NULL OR peer.task IS NULL))
          ORDER BY CASE WHEN t.status='qa_queued' THEN 0 ELSE 1 END,t.created,t.number
        `);
        let t,phase,provider,client;
        for(const candidate of candidates){
          phase=candidate.status==='qa_queued'?'qa':'build';
          const role=roleFor(candidate,phase,slot);
          provider=routing(candidate.project)[role];
          client=resolve(provider);
          if(client){t=candidate;break}
        }
        if(!t)return null;
        const id = randomUUID();
        runSql("INSERT INTO runs(id,task,revision,phase,status,started) VALUES(?,?,?,?,'running',?)",id,t.id,t.revision,phase,time());
        set(t.id,phase === 'build' ? 'building' : 'checking');
        const agent=agentName(t.operation,phase,t.route?slot:1);
        runSql('INSERT INTO assignments(run,agent,provider,model) VALUES(?,?,?,?)',id,agent,provider,client.model??null);
        note(t.id,'start',agent+' · '+provider+' 已领取 V'+t.revision);
        return {...t,id,task:t.id,phase,provider,needs:dependencies(t.id)};
      });
    },
    finish(id,{ok,summary = '',artifact,steps,qaRejected=false}) {
      return transact(() => {
        const row = query('SELECT r.*,t.qa FROM runs r JOIN tasks t ON r.task=t.id WHERE r.id=?',id);
        if (!row || row.status !== 'running') return;
        const build = row.phase === 'qa' && query("SELECT sha FROM runs WHERE task=? AND revision=? AND phase='build' AND status='passed'",row.task,row.revision);
        const validArtifact = Boolean(artifact?.sha) && (row.phase === 'build' || build?.sha === artifact.sha);
        const passed = ok === true && validArtifact;
        if (ok === true && !validArtifact) summary = '交付哈希缺失或与同版本构建不一致。';
        runSql('UPDATE runs SET status=?,ended=?,summary=?,sha=?,bytes=? WHERE id=?',passed ? 'passed' : 'failed',time(),String(summary).slice(0,8000),artifact?.sha ?? null,artifact?.bytes ?? null,id);
        const job=query('SELECT * FROM route_tasks WHERE task=?',row.task);
        if(passed && ['plan','work'].includes(job?.operation)){
          if(job.operation==='plan'){
            const route=query('SELECT * FROM routes WHERE id=?',job.route);
            if(route.preview)runSql('UPDATE routes SET draft=? WHERE id=?',JSON.stringify(normalizeSteps(steps)),job.route);
            else launch(route,steps);
          }
          set(row.task,'done');
          note(row.task,'handoff',job.operation==='plan'?'拆解完成':'交付已归档，供后续 Agent 使用');
          return;
        }
        if(!passed && qaRejected && row.phase==='qa' && job?.operation==='merge' && validArtifact &&
           !query("SELECT 1 FROM activity WHERE task=? AND kind='auto_fix'",row.task)){
          note(row.task,'auto_fix','独立 QA 提出修订，自动重做一次');
          const original=query('SELECT feedback FROM tasks WHERE id=?',row.task).feedback;
          requeue(row.task,[original,summary].filter(Boolean).join('\n'),'交给合并 Agent 复修');
          return;
        }
        const status = passed ? row.phase === 'build' && row.qa ? 'qa_queued' : 'review' : 'failed';
        set(row.task,status);
        note(row.task,status,passed ? (status === 'qa_queued' ? '交付已生成，等待独立 QA' : '交付待人工验收') : '执行受阻，可查看运行详情并重新派单');
      });
    },
    acceptanceRun(project,id,revision) {
      const task = getTask(project,id);
      if (revision !== task.revision) throw new Error('交付版本已更新，请重新打开验收。');
      if (task.status !== 'review') throw new Error('任务还未到人工验收');
      return query("SELECT * FROM runs WHERE task=? AND revision=? AND phase='build' AND status='passed'",id,task.revision);
    },
    accept(project,id,revision) {
      transact(() => {
        const task = getTask(project,id);
        if (revision !== undefined && revision !== task.revision) throw new Error('交付版本已更新，请重新打开验收。');
        const result = runSql("UPDATE tasks SET status='done',updated=? WHERE id=? AND status='review'",time(),id);
        if (!result.changes) throw new Error('任务还未到人工验收');
        note(id,'accepted','人工验收通过');
      });
    },
    returnTask(project,id,feedback,revision) {
      const text = value(feedback,1800);
      transact(() => {
        const row = getTask(project,id);
        if (revision !== undefined && revision !== row.revision) throw new Error('交付版本已更新，请重新打开验收。');
        if (row.status !== 'review') throw new Error('只有待验收任务可以退回');
        runSql("UPDATE tasks SET status='returned',feedback=?,updated=? WHERE id=?",text,time(),id);
        note(id,'returned',text);
      });
    },
    recover() {
      for (const row of all("SELECT id FROM runs WHERE status='running'"))
        this.finish(row.id,{ok:false,summary:'工作台曾中断。旧记录已保留，请重新发起任务。'});
    }
  };
}
