import {renderBoard,statusText} from './workflow.js';
import {artboard} from './artboard.js';
import {icon} from './icons.js';
import {agentPanel,agentText,connected} from './agents.js';
export const attention = new Set(['failed','returned','review','blocked']);
export const running = new Set(['queued','building','qa_queued','checking']);

export function stageFlow(stages,tasks) {
  return stages.map(([key,title,gate])=>{
    const items=tasks.filter(task=>task.stage===key);
    const done=items.filter(task=>task.status==='done').length;
    const state=!items.length?'empty':done===items.length?'complete':
      items.some(task=>attention.has(task.status))?'attention':'active';
    return {key,title,gate,items,done,state};
  });
}

export function taskFlow(task,runs) {
  const currentRuns=runs.filter(run=>run.revision===task.revision);
  const build=currentRuns.find(run=>run.phase==='build');
  const qa=currentRuns.find(run=>run.phase==='qa');
  const status=task.status;
  const pending=['ready','blocked','queued'].includes(status);
  const steps=[
    {key:'dispatch',title:'派单',state:status==='blocked'?'attention':pending?'current':'complete',caption:status==='blocked'?'等前置验收':status==='ready'?'可派单':status==='queued'?'已入队':'已派单'},
    {key:'build',title:'执行',state:build?.status==='passed'?'complete':build?.status==='failed'?'attention':status==='building'?'current':'future',
      caption:build?.status==='passed'?'已交付':build?.status==='failed'?'失败':status==='building'?'执行中':'待执行'},
    {key:'review',title:'人工验收',state:status==='done'?'complete':status==='review'?'current':status==='returned'?'attention':'future',
      caption:status==='done'?'已验收':status==='review'?'待你确认':status==='returned'?'已退回':'待验收'}
  ];
  if(task.qa) steps.splice(2,0,{key:'qa',title:'独立 QA',
    state:qa?.status==='passed'?'complete':qa?.status==='failed'?'attention':['qa_queued','checking'].includes(status)?'current':'future',
    caption:qa?.status==='passed'?'通过':qa?.status==='failed'?'失败':status==='checking'?'验证中':status==='qa_queued'?'待验证':'未开始'});
  return steps;
}

const $ = id => document.getElementById(id);
const main = globalThis.document?.getElementById('main');
const labels = {
 ready:'待派单',queued:'待执行',blocked:'等前置验收',building:'执行中',qa_queued:'等待 QA',
 checking:'QA 中',review:'待验收',done:'已验收',failed:'受阻',returned:'待修改',
 running:'运行中',passed:'通过'
};
const openEvidence = new Set();
const openRuns = new Set();
const logs = new Map();
const formatter = new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
let meta, projectView, detail, currentVersion, ticket=0, toastTimer, sending=false, pendingAction, filter='';

function node(tag, cls='', ...children) {
  const el=document.createElement(tag);
  el.className=cls;
  el.append(...children.filter(child=>child!==null && child!==undefined && child!==false));
  return el;
}
function button(text, cls, action) {
  const el=node('button',cls,text);
  el.type='button';
  el.addEventListener('click',action);
  return el;
}
function link(text,href,cls='') {
  const el=node('a',cls,text);
  el.href=href;
  return el;
}
const label = status => node('span','pill '+status,labels[status]??status);
const id = task => 'T-'+String(task.number).padStart(3,'0');
const date = value => value ? formatter.format(new Date(value)) : '';
const path = (project,task) => '/api/projects/'+project+(task?'/tasks/'+task:'');
const route = (project,section='') => '#'+project+(section?'/'+section:'');
const stageName = key => meta.stages.find(row=>row[0]===key)?.[1]??key;
function selection() {
  const [project,tab]=location.hash.slice(1).split('/');
  return [meta?.projects.find(row=>row.id===project)?.id??meta?.projects.find(row=>row.id===localStorage.getItem("studio.project"))?.id??meta?.projects.at(-1)?.id,tab];
}
async function request(url,payload) {
  const response = await fetch(url,payload===undefined?undefined:{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error??'请求失败');
  return data;
}
function notice(message,error=false) {
  $('toast').textContent=message;
  $('toast').className=error?'error':'';
  $('toast').hidden=false;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>{$('toast').hidden=true},4500);
}
async function refresh(force=false) {
  const token=++ticket;
  try {
    const nextMeta=await request('/api/meta');
    if(token!==ticket)return;
    meta=nextMeta;
    const [project,tab]=selection();
    const [view,selected]=await Promise.all([
      project ? request(path(project)) : null,
      project && /^[a-f0-9-]{36}$/.test(tab??'') ? request(path(project,tab)).catch(()=>null) : null
    ]);
    if (token!==ticket) return;
    const serialized=JSON.stringify([meta,selected?{project:view.project,tasks:view.tasks.filter(t=>t.needs.some(n=>n.id===tab))}:view,selected,location.hash]);
    if (!force && serialized===currentVersion) {
      for (const log of main.querySelectorAll('details[open] [data-active-log]')) loadLog(log,log.dataset.activeLog);
      return;
    }
    currentVersion=serialized;
    projectView=view;
    detail=selected;
    draw();
  } catch (error) {
    if (token===ticket) notice(error.message,true);
  }
}
function navLink(text, href, active, cls='') {
  const a=link(text,href,[cls,active?'active':''].join(' '));
  if (active) a.setAttribute('aria-current','page');
  return a;
}
function draw() {
  const [projectId,tab]=selection();
  main.querySelector('.diagram')?.cleanup?.();
  const clients=meta.agents.filter(connected);
  $('connection').textContent=clients.length?'已启用 '+clients.length+' 个执行端':'尚未接入 Agent';
  $('connection').classList.toggle('connected',clients.length>0);
  const agentsPage=()=>agentPanel(meta,projectView,{node,button,request,refresh,notice,show,input,select,createProject});
  $('projects').replaceChildren(...meta.projects.map(p=>{
    const item=navLink('',route(p.id),p.id===projectId,'project-link');
    const symbol=node('span','project-icon',Array.from(p.name)[0]);
    item.append(symbol,node('span','',p.name));
    return item;
  }));
  const demo=link('试玩示例 · 炽轨','/examples/neon-rush/','project-link');
  demo.target='_blank';
  demo.rel='noopener noreferrer';
  demo.prepend(node('span','project-icon',icon('play',15)));
  demo.append(icon('external',14));
  $('projects').append(demo);
  if(!projectView){
    $('menu').replaceChildren(navLink('Agent 接入','#/agents',true,'menu-link'));
    main.replaceChildren(node('div','breadcrumb',icon('command',16),'本机工作台'),
      node('header','page-head',node('h1','','Agent 接入')),agentsPage());
    return;
  }
  localStorage.setItem('studio.project',projectId);
  const {project,tasks}=projectView;
  const pending=tasks.filter(t=>t.status==='review').length;
  const nav=(name,caption,key,active,qty)=>{
    const a=navLink('',route(projectId,key),active,'menu-link');
    a.append(icon(name),caption);
    if(qty)a.append(node('span','nav-badge',String(qty)));
    return a;
  };
  $('menu').replaceChildren(
    nav('flow','任务编排','',!tab||tab.startsWith('stage-')||tab==='milestones'),
    nav('list','任务清单','tasks',tab==='tasks'||!!detail),
    nav('review','验收台','reviews',tab==='reviews',pending),
    nav('library','技能参考','refs',tab==='refs'),
    nav('command','Agent 接入','agents',tab==='agents'));
  const settings=button('','settings-btn',()=>projectSettings(project));
  settings.append(icon('settings',17),'派单设置');
  $('settings').replaceChildren(settings);
  const newRoute=()=>createRoute(project,tasks);
  const create=button('','primary',newRoute);
  create.append(icon('plus',18),'拟定路线');
  const add=button('','secondary',()=>createTask(project,tasks));
  add.append(icon('plus',16),'新建任务');
  const overview=!tab||tab==='milestones'||tab?.startsWith('stage-');
  const switcher=node('div','segmented',navLink('任务流',route(projectId),!tab),navLink('里程碑',route(projectId,'milestones'),Boolean(tab)));
  const pageName=tab==='agents'?'Agent 接入':detail?'任务详情':tab==='tasks'?'任务清单':tab==='refs'?'技能参考':tab==='reviews'?'验收台':'任务编排';
  const trail=node('div','breadcrumb',icon('folder',16),link(project.name,route(projectId)),node('span','','/'),pageName);
  if(meta.preview)trail.append(node('span','preview-label','独立副本'));
  const back=link('',route(projectId),'back-link');
  back.append(icon('back',16),'返回编排');
  const banner=node('header','page-head',
    node('div','page-title',node('h1','',overview?project.name:pageName),overview&&switcher),
    detail||tab==='agents'?back:node('div','actions',add,create));
  let content;
  if(detail)content=renderDetail(project,detail,tasks);
  else if(tab==='agents')content=agentsPage();
  else if(tab==='tasks')content=renderTasks(project,tasks);
  else if(tab==='reviews')content=renderInbox(project,tasks);
  else if(tab==='refs')content=renderRefs(project,projectView.refs);
  else if(tab)content=renderOverview(project,tasks,tab.startsWith('stage-')?tab.slice(6):null);
  else content=renderBoard(projectView,labels,{create:newRoute,edit:r=>editSteps(project,r),redraw:draw,space:meta.taskSpace,clients:meta.agents,agentText});
  const missing=Object.values(projectView.routing).some(id=>!meta.active.includes(id));
  if(missing&&tab!=='agents'){
    const warn=node('div','agents-warning',icon('warn',17),'项目有未接入的岗位，对应任务会等待执行。',
      link('配置 Agent',route(projectId,'agents')));
    content=node('div','',warn,content);
  }
  const focusSearch=document.activeElement?.id==='search';
  const position=focusSearch ? document.activeElement.selectionStart : null;
  main.replaceChildren(trail,banner,content);
  if(focusSearch && $('search')) { $('search').focus({preventScroll:true}); $('search').setSelectionRange(position,position); }
}
const stateIcon = {complete:'✓',current:'●',attention:'!',future:'○',active:'●',empty:'○'};
const stageText={complete:'已完成',active:'推进中',attention:'需关注',empty:'未安排'};
const glyph = state => {
  const dot=node('span','node-glyph '+state,stateIcon[state]);
  dot.setAttribute('aria-hidden','true');
  return dot;
};
function taskLabel(t){
  return node('span','pill '+t.status,statusText(t,labels));
}
function renderInbox(project,tasks){
  const wrap=node('div','detail-grid');
  for(const [caption,matches] of [['待你验收',['review']],['执行受阻',['failed','returned']],['已验收',['done']]]){
    const items=tasks.filter(t=>matches.includes(t.status)&&!(t.status==='done'&&['plan','work'].includes(t.operation)));
    wrap.append(node('section','panel group',node('h2','',caption+' · '+items.length),
      ...items.map(t=>taskRow(project,t)),!items.length&&node('p','muted','暂无任务')));
  }
  return wrap;
}
function taskRow(project,t) {
  const anchor=link('',route(project.id,t.id),'task-row');
  const info=node('div','task-name',node('span','serial',id(t)),node('strong','',t.title));
  if (t.status==='blocked') info.append(node('small','muted','等待 '+t.needs.filter(row=>row.status!=='done').map(id).join('、')+' 验收'));
  if(t.issue)info.append(node('small','issue',t.issue.slice(0,130)));
  anchor.append(info,taskLabel(t));
  return anchor;
}
function taskCard(project,t) {
  const a=link('',route(project.id,t.id),'map-task '+t.status);
  a.append(node('span','task-meta',node('span','serial',id(t)),taskLabel(t)),node('strong','',t.title));
  const blocking=t.needs.filter(row=>row.status!=='done');
  if(blocking.length) a.append(node('small','muted','等 '+blocking.map(id).join('、')));
  return a;
}

function renderOverview(project,tasks,chosen) {
  const stages=stageFlow(meta.stages,tasks);
  const focus=stages.find(s=>s.key===chosen)??stages.find(s=>s.state==='attention')??stages.find(s=>s.state==='active')??stages.find(s=>s.items.length)??stages[0];
  const done=tasks.filter(t=>t.status==='done').length;
  const count=tasks.filter(t=>attention.has(t.status)).length;
  const progress=node('progress','');
  progress.max=Math.max(1,tasks.length);
  progress.value=done;
  progress.setAttribute('aria-label','已完成任务');
  const stageList=node('ol','stage-map');
  for (const stage of stages) {
    const a=navLink('',route(project.id,'stage-'+stage.key),stage===focus,'stage-node '+stage.state);
    a.append(glyph(stage.state),node('strong','',stage.title),node('small','node-caption',stage.items.length ? stage.done+'/'+stage.items.length+' · '+stageText[stage.state] : stageText[stage.state]));
    stageList.append(node('li','',a));
  }
  const laneMap=node('div','task-lanes');
  const phases=[
    ['待开始',t=>t.status==='ready'||t.status==='blocked'],
    ['执行与 QA',t=>running.has(t.status)||t.status==='failed'||t.status==='returned'],
    ['验收',t=>t.status==='review'||t.status==='done']
  ];
  for(const [caption,match] of phases) {
    const items=focus.items.filter(match);
    const lane=node('section','map-lane',node('div','lane-title',node('h3','',caption),node('span','lane-count',String(items.length))));
    if(items.length) lane.append(...items.slice(0,4).map(t=>taskCard(project,t)));
    else lane.append(node('p','empty-lane','暂无任务'));
    if(items.length>4) lane.append(link('查看全部任务',route(project.id,'tasks')));
    laneMap.append(lane);
  }
  const signals=tasks.filter(t=>attention.has(t.status));
  const watch=node('aside','panel map-watch',node('div','map-heading',node('h2','','需要关注'),node('span','lane-count',String(count))));
  if(signals.length) watch.append(...signals.slice(0,5).map(t=>taskCard(project,t)));
  else watch.append(node('p','empty-lane','暂无待处理任务'));
  if(signals.length>5) watch.append(link('查看全部任务',route(project.id,'tasks')));
  return node('div','overview',
    node('section','panel project-map',
      node('div','map-heading',node('h2','','项目路线'),
        node('div','map-progress',node('span','serial',done+' / '+tasks.length+' 已完成'),progress)),
      stageList),
    node('div','board-layout',
      node('section','panel focus-stage',
        node('div','map-heading',node('div','',node('h2','',focus.title),node('p','muted',focus.gate)),
          button('＋ 添加任务','secondary',()=>createTask(project,tasks,focus.key))),
        laneMap),
      watch));
}

function renderTasks(project,tasks) {
  const form=node('div','search-box');
  const search=node('input',''); search.type='search';search.id='search';search.value=filter;search.placeholder='搜索编号、标题、需求或进度';
  const cap=node('label','','搜索任务');cap.htmlFor='search';
  const results=node('div','');
  function paint(){
    const query=filter.trim().toLowerCase();
    const matches=tasks.filter(t=>[id(t),t.title,t.brief,t.checkText,stageName(t.stage),labels[t.status]].join(' ').toLowerCase().includes(query));
    results.replaceChildren(node('p','muted count',matches.length+' 项任务'),...matches.map(t=>taskRow(project,t)));
  }
  search.addEventListener('input',()=>{filter=search.value;paint()});
  paint();
  form.append(cap,search);
  return node('section','panel group',form,results);
}
async function loadLog(log,route) {
  try {
    const response=await fetch(route);
    if(!response.ok) throw new Error('日志尚不可用');
    const text=await response.text();
    logs.set(route,text);
    if(log.textContent!==text) log.textContent=text;
  } catch (error) {log.textContent=error.message;}
}
function evidenceFold(key,title,content) {
  const fold=node('details','panel group evidence-block',node('summary','',title),content);
  fold.open=openEvidence.has(key);
  fold.addEventListener('toggle',()=>fold.open?openEvidence.add(key):openEvidence.delete(key));
  return fold;
}

function renderDetail(project,{task,runs,activity,godotScripts=[],annotations=[]},tasks) {
  const actions=node('div','actions');
  const role=['merge','plan'].includes(task.operation)?task.operation:'work';
  const provider=id=>meta.agents.find(a=>a.id===id);
  const next=provider(projectView.routing[role]);
  if(['ready','failed','returned'].includes(task.status)){
    if(connected(next)&&(!task.qa||meta.active.includes(projectView.routing.qa))){
      const caption=godotScripts.length?'运行 Godot 并派单':task.status==='ready'?'派给 '+agentText(next):'重新派单';
      actions.append(button(caption,'primary',()=>applyAction(project,task,'dispatch')));
    }else actions.append(link('接入执行端',route(project.id,'agents'),'button primary'));
  }
  const preview=artboard({task,runs,annotations},{node,button,request,show,input,notice,refresh,
    accept:n=>reviewTask(project,task,true,n),sendBack:()=>reviewTask(project,task,false)});
  const card=node('section','panel group task-detail',node('div','detail-heading',
    node('div','',node('div','serial',id(task)+'  ·  '+stageName(task.stage)+'  ·  版本 '+task.revision),node('h2','',task.title)),taskLabel(task)));
  if(task.agent)card.append(node('p','assignee',icon('command',15),task.agent+' · '+agentText(provider(task.provider))+(task.model?' · '+task.model:'')));
  if(task.status==='review')card.append(node('p','acceptance-check',task.checkText));
  if(task.issue)card.append(node('p','issue preline',task.issue));

  const flow=node('ol','task-flow');
  flow.setAttribute('aria-label','任务推进步骤');
  for(const step of taskFlow(task,runs)) {
    if(step.key==='review' && ['plan','work'].includes(task.operation)){
      step.title='自动交接';
      step.caption=task.status==='done'?'已归档':'待交付';
    }
    const item=node('li','flow-step '+step.state,glyph(step.state),node('strong','',step.title),node('small','node-caption',step.caption));
    if(step.state==='current') item.setAttribute('aria-current','step');
    flow.append(item);
  }
  card.append(flow);
  const latest=runs.find(row=>row.revision===task.revision && row.godot);
  const reportLink=run=>{
    const a=link('查看引擎报告','/godot/'+project.id+'/'+task.id+'/'+run.id,'button secondary');
    a.target='_blank';a.rel='noopener';
    return a;
  };
  if (latest) {
    const check=latest.godot;
    card.append(node('div','actions',node('strong','',check.passed?'Godot 回归通过':'Godot 回归受阻'),
      node('span','muted',check.scripts+' 个脚本 · '+check.checks+' 项断言'),reportLink(latest)));
  } else if(godotScripts.length) card.append(node('p','muted','派单时将在工程副本运行 '+godotScripts.length+' 个 Godot 脚本。'));
  if (actions.childElementCount) card.append(actions);
  const requirements=node('div','fold-content',node('h3','','任务目标'),node('p','preline',task.brief),node('h3','','验收标准'),node('p','preline',task.checkText));
  if(task.feedback) requirements.append(node('div','feedback',node('strong','','最近反馈'),node('p','preline',task.feedback)));
  const downstream=tasks.filter(child=>child.needs.some(dep=>dep.id===task.id));
  const deps=Boolean(task.needs.length||downstream.length) && node('section','panel group',
    node('h2','','任务依赖'),
    node('div','dep-map',
      node('div','dep-column',node('h3','','前置'),...(task.needs.length?task.needs.map(prior=>taskCard(project,{...prior,needs:[]})):[node('p','muted','无前置')])),
      node('div','dep-current',node('span','serial',id(task)),node('strong','',task.title),label(task.status)),
      node('div','dep-column',node('h3','','后续'),...(downstream.length?downstream.map(child=>taskCard(project,child)):[node('p','muted','无后续')]))));
  const timeline=node('div','fold-content');
  if (!runs.length) timeline.append(node('p','muted','尚无运行记录。'));
  for (const run of runs) {
    const fold=node('details','run');
    fold.open=openRuns.has(run.id);
    const logRoute='/log/'+project.id+'/'+task.id+'/'+run.id;
    const log=node('pre','log',logs.get(logRoute)??'正在读取…');
    if(run.status==='running') log.dataset.activeLog=logRoute;
    const update = () => loadLog(log,logRoute);
    fold.addEventListener('toggle',()=>{
      if (fold.open) {openRuns.add(run.id);update();}
      else openRuns.delete(run.id);
    });
    if (fold.open) update();
    fold.append(node('summary','',node('strong','',(run.agent??(run.phase==='qa'?'独立 QA':'执行'))+' · '+agentText(provider(run.provider??'codex'))+(run.model?' · '+run.model:'')),node('span','serial','V'+run.revision+' · '+date(run.started)),label(run.status)));
    if(run.summary) fold.append(node('p','preline',run.summary));
    if(run.sha) fold.append(node('p','serial break','SHA-256 '+run.sha));
    if(run.godot) fold.append(reportLink(run));
    if(run.phase==='build' && run.status==='passed'){
      const artifact=link('打开该版交付','/artifact/'+project.id+'/'+task.id+'/'+run.id);
      artifact.target='_blank';artifact.rel='noopener';fold.append(artifact);
    }
    fold.append(log);
    timeline.append(fold);
  }
  const history=node('div','fold-content',...activity.map(event=>node('p','event',node('time','serial',date(event.at)),node('span','preline',event.message))));
  return node('div','detail-grid',card,preview,deps,evidenceFold(task.id+'/brief','任务目标与验收标准',requirements),evidenceFold(task.id+'/runs','运行与交付 · '+runs.length,timeline),evidenceFold(task.id+'/history','状态记录 · '+activity.length,history));
}
function renderRefs(project,refs) {
  const panel=node('section','panel group',node('div','detail-heading',node('h2','','候选方法'),button('添加参考','secondary',()=>createRef(project))));
  if (!refs.length) panel.append(node('p','muted','可以登记 GitHub 上的技能与方法，并记录适用条件。'));
  for (const ref of refs) {
    const anchor=link(ref.title,ref.url);
    anchor.target='_blank';anchor.rel='noopener noreferrer';
    panel.append(node('article','ref',anchor,ref.note&&node('p','preline',ref.note)));
  }
  return panel;
}
function input(name,caption,{area=false,required=true,max=100,value=''}={}) {
  const el=node(area?'textarea':'input','');
  el.id='field-'+name;el.name=name;el.required=required;el.maxLength=max;el.value=value;
  return node('label','field',node('span','',caption),el);
}
function select(name,caption,options,value) {
  const el=node('select','');
  el.name=name;
  for (const [key,caption] of options) {const item=node('option','',caption);item.value=key;el.append(item)}
  if(value) el.value=value;
  return node('label','field',node('span','',caption),el);
}
function checkbox(name,caption,checked) {
  const el=node('input','');
  el.type='checkbox';el.name=name;el.checked=checked;
  return node('label','check',el,caption);
}
function show(title,fields,submit,action) {
  const heading=node('h2','',title);heading.id='dialog-title';
  $('form-fields').replaceChildren(heading,...fields);
  $('form-error').hidden=true;
  $('submit').textContent=submit;
  pendingAction=action;
  if(!$('dialog').open)$('dialog').showModal();
  $('dialog').scrollTop=0;
}
function createProject() {
  const options=meta.agents.filter(connected).map(a=>[a.id,agentText(a)]);
  const field=options.length?select('provider','默认执行端',options):node('p','muted','可先创建项目，接入 Agent 后再自动执行。');
  show('新建项目',[input('name','项目名称',{max:70}),input('description','项目说明',{max:400,area:true,required:false}),field,checkbox('auto','按依赖自动派单',false)],'创建项目',async fields=>{
    const p=await request('/api/projects',{name:fields.get('name'),description:fields.get('description'),provider:fields.get('provider'),auto:fields.has('auto')});
    location.hash=route(p.id);
  });
}
function projectSettings(project) {
  show('项目派单方式',[node('p','muted','路线任务始终按依赖自动领取。此设置用于单独创建的任务。'),checkbox('auto','独立任务满足前置条件后自动派给执行 1',Boolean(project.auto))],'保存',fields=>request(path(project.id)+'/settings',{auto:fields.has('auto')}));
}
function createRoute(project,tasks){
  const mode=select('mode','拆解方式',[['auto','AI 拆解后自动开工'],['preview','先看 AI 草案，再决定开工'],['manual','我来编排子任务']]);
  const goal=input('goal','开发目标',{max:3500,area:true});
  goal.querySelector('textarea').placeholder='例如，做一个能试玩的双灯谜题。点击开关改变灯光，两灯同亮即可过关。';
  const base=tasks.filter(t=>t.status==='done' && !['work','plan'].includes(t.operation));
  const submit=async data=>{
    const body=Object.fromEntries(data);
    body.preview=body.mode==='preview';
    if(body.mode==='manual'){
      editSteps(project,{...body,draft:[{},{}]},true);
      return false;
    }
    await beginRoute(project,body);
  };
  show('拟定开发路线',[input('title','路线名称',{max:70}),goal,
    input('check','最终验收标准',{max:1800,area:true}),mode,
    node('div','form-pair',select('stage','阶段',meta.stages,'prototype'),select('kind','最终交付',[['html','可试玩 HTML'],['text','文本交付']])),
    base.length?select('base','沿用已验收成果',[['','从头开始'],...base.map(t=>[t.id,id(t)+' '+t.title])]):null,
    node('p','muted form-hint','独立任务可并行执行，合并后由独立 QA 检查，最后交给你验收。')].filter(Boolean),'开始拆解',submit);
  mode.querySelector('select').onchange=e=>{$('submit').textContent=e.target.value==='manual'?'编排任务':'开始拆解'};
}
async function beginRoute(project,body){
  const result=await request(path(project.id)+'/routes',body);
  sessionStorage.setItem('studio.route.'+project.id,result.id);
  location.hash=route(project.id);
}
function editSteps(project,definition,manual=false){
  const rows=node('div','edit-steps');
  function append(step){
    const i=rows.children.length;
    const row=node('fieldset','step-edit',node('legend','','任务 '+(i+1)),
      input('name'+i,'短标题',{max:60,value:step.title??''}),
      input('brief'+i,'任务目标',{max:2000,area:true,value:step.brief??''}),
      input('check'+i,'验收条件',{max:1000,value:step.check??''}),
      node('div','form-pair',select('kind'+i,'交付形式',[['text','文本或源码片段'],['html','单页 HTML']],step.kind),
      input('needs'+i,'依赖序号，用逗号分隔',{required:false,value:step.needs?.join(',')??''})));
    rows.append(row);
  }
  definition.draft.forEach(append);
  const controls=node('div','actions',button('添加任务','secondary',()=>{if(rows.children.length<6)append({})}),
    button('移除末项','secondary',()=>{if(rows.children.length>2)rows.lastChild.remove()}));
  show('编排任务 · '+definition.title,[rows,controls],'启动协作',async data=>{
    const steps=Array.from(rows.children,(_,i)=>({
      title:data.get('name'+i),brief:data.get('brief'+i),check:data.get('check'+i),kind:data.get('kind'+i),
      needs:data.get('needs'+i).split(/[，,\s]+/).filter(Boolean).map(Number)
    }));
    if(manual)await beginRoute(project,{...definition,steps});
    else await request(path(project.id)+'/routes/'+definition.id+'/launch',{steps});
  });
}
function createTask(project,tasks,stage='prototype') {
  const deps=node('details','deps',node('summary','','选择前置任务'));
  deps.append(...tasks.map(t=>{
    const field=checkbox('needs',id(t)+' · '+t.title,false);
    field.querySelector('input').value=t.id;
    return field;
  }));
  show('新建任务',[
    input('title','任务标题'),input('brief','任务目标与交付要求',{max:4500,area:true}),input('check','验收标准',{max:2000,area:true}),
    select('stage','制作阶段',meta.stages,stage),select('kind','交付形式',[['html','可试玩单页 HTML'],['text','文本交付']]),
    checkbox('qa','交付后运行独立 QA',true),tasks.length&&deps
  ].filter(Boolean),'创建任务',async fields=>{
    const task=await request(path(project.id)+'/tasks',{
      title:fields.get('title'),brief:fields.get('brief'),check:fields.get('check'),stage:fields.get('stage'),kind:fields.get('kind'),qa:fields.has('qa'),needs:fields.getAll('needs')
    });
    location.hash=route(project.id,task.id);
  });
}
async function applyAction(project,task,action,data={}){
  try {await request(path(project.id,task.id)+'/'+action,data);await refresh(true);}
  catch(error){notice(error.message,true);}
}
function reviewTask(project,task,accept,marks=0){
  const fields=accept?[node('p','muted',marks?'本版仍有 '+marks+' 条标注。确认后保留标注记录，并按当前版本验收。':'确认当前版本后，依赖它的任务可以继续。')]:[input('feedback','修改要求',{area:true,max:1800})];
  const action=accept?'accept':'return';
  show(accept?'验收当前交付':'退回当前交付',fields,accept?'确认验收':'确认退回',data=>request(path(project.id,task.id)+'/'+action,{feedback:data.get('feedback'),revision:task.revision}));
}
function createRef(project){
  show('添加技能参考',[input('title','名称'),input('url','GitHub 链接',{max:1500}),input('note','适用性或评估笔记',{area:true,max:1800,required:false})],
    '添加参考',data=>request(path(project.id)+'/refs',Object.fromEntries(data)));
}

if (main) {
  $('form').addEventListener('submit',async event=>{
    event.preventDefault();
    if (sending) return;
    const fields=new FormData(event.currentTarget);
    try {
      sending=true;
      $('submit').disabled=true;
      $('cancel').disabled=true;
      if(await pendingAction(fields)===false)return;
      $('dialog').close();
      await refresh(true);
    } catch(error) {
      $('form-error').textContent=error.message;
      $('form-error').hidden=false;
    } finally {
      sending=false;
      $('submit').disabled=false;
      $('cancel').disabled=false;
    }
  });
  $('dialog').addEventListener('close',()=>{
    const key=$('form-fields').querySelector('input[type=password]');
    if(key)key.value='';
  });
  $('dialog').addEventListener('cancel',event=>{if(sending) event.preventDefault()});
  $('cancel').addEventListener('click',()=>$('dialog').close());
  $('new-project').addEventListener('click',createProject);
  window.addEventListener('hashchange',()=>refresh(true));
  await refresh();
  setInterval(()=>{if(!$('dialog').open&&!main.querySelector('.agent-page'))refresh()},3500);
}
