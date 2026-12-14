import {icon,portrait} from './icons.js';

const inFlight=new Set(['building','queued','checking','qa_queued']);
export const taskNumber=t=>'T-'+String(t.number).padStart(3,'0');
const short=t=>t.title.split(' · ')[0];
const roleTitle={plan:'规划 Agent',work:'执行 Agent',work2:'执行 Agent',merge:'合并 Agent',qa:'独立 QA',human:'制作人'};
export function roleOf(t){
  if(t.status==='checking'||t.status==='qa_queued')return 'qa';
  if(t.operation && t.operation!=='work')return t.operation;
  return t.agent?.endsWith('2')?'work2':'work';
}
function el(tag,cls,...children){
  const element=document.createElement(tag);
  element.className=cls;
  element.append(...children.filter(x=>x!=null));
  return element;
}
function action(title,fn,cls=''){
  const b=el('button',cls,title);
  b.type='button';b.addEventListener('click',fn);return b;
}
function nav(href,cls,...children){
  const a=el('a',cls,...children);
  a.href=href;return a;
}
export function statusText(t,labels){
  if(t.status==='done' && t.operation==='work')return '已交付';
  if(t.status==='done' && t.operation==='plan')return '已拆解';
  if(t.status==='ready' && t.route)return '待领取';
  return labels[t.status]??t.status;
}

// Lay out a DAG in submission order. Only split the final job into visible phases
// when its real QA and acceptance records are part of this route.
export function layoutGraph(tasks) {
  const nodes=[];
  const depths=new Map();
  const merge=tasks.find(t=>t.operation==='merge');
  for(const task of tasks){
    const needs=task.needs.map(t=>t.id).filter(id=>depths.has(id));
    const depth=Math.max(0,...needs.map(id=>depths.get(id)+1));
    depths.set(task.id,depth);
    let status=task.status;
    if(task===merge && (['checking','qa_queued','review','done','returned'].includes(status) || task.qaFailed))status='done';
    nodes.push({id:task.id,task,depth,needs,status,title:short(task),
      role:task===merge?'merge':roleOf(task),caption:task.operation==='merge'?'已合并':null});
  }
  if(merge){
    const depth=depths.get(merge.id);
    const qa=merge.qaFailed?'failed':['review','done','returned'].includes(merge.status)?'done':
      ['checking','qa_queued'].includes(merge.status)?merge.status:'blocked';
    const human=['review','done','returned'].includes(merge.status)?merge.status:'blocked';
    nodes.push({task:merge,id:'qa',depth:depth+1,needs:[merge.id],role:'qa',status:qa,title:'独立验证',caption:'已通过'});
    nodes.push({task:merge,id:'human',depth:depth+2,needs:['qa'],role:'human',status:human,title:'审美验收'});
  }
  const layers=[];
  for(const n of nodes)(layers[n.depth]??=[]).push(n);
  return {nodes,layers};
}

export function graphPanel(project,tasks,labels,options={}){
  const {layers,nodes}=layoutGraph(tasks);
  const rows=Math.max(1,...layers.map(l=>l.length));
  const width=176, height=96, gapX=44, gapY=26;
  const mapW=layers.length*(width+gapX)-gapX+64;
  const mapH=rows*(height+gapY)-gapY+70;
  const area=el('div','diagram');
  const viewport=el('div','sheet');
  const plane=el('div','plane');
  const canvas=el('canvas','wires');
  canvas.width=mapW*2;canvas.height=mapH*2;
  const ctx=canvas.getContext('2d');ctx.scale(2,2);
  const refs=new Map();
  plane.style.width=mapW+'px';plane.style.height=mapH+'px';
  plane.append(canvas);
  for(const layer of layers)layer.forEach((n,i)=>{
    const x=32+n.depth*(width+gapX);
    const y=(mapH-height)/2+(i-(layer.length-1)/2)*(height+gapY);
    const status=n.status==='done'&&n.caption?n.caption:
      n.status==='blocked'?'等待前置':statusText({...n.task,status:n.status},labels);
    const badge=el('span','state '+n.status,status);
    const ref=el('span','code',taskNumber(n.task));
    const heading=el('div','node-line',portrait(n.role),el('strong','',n.title));
    const b=nav('#'+project.id+'/'+n.task.id,'graph-task '+n.status,heading,el('div','node-bottom',badge,ref));
    b.title=n.task.title+' · '+status;
    b.setAttribute('aria-label',taskNumber(n.task)+' '+n.title+' · '+status);
    b.style.left=x+'px';b.style.top=y+'px';
    if(n.needs.length)b.classList.add('has-in');
    if(nodes.some(other=>other.needs.includes(n.id)))b.classList.add('has-out');
    const related=()=>{paint(n.id);};
    b.addEventListener('mouseenter',related);b.addEventListener('focus',related);
    b.addEventListener('mouseleave',()=>paint());b.addEventListener('blur',()=>paint());
    plane.append(b);refs.set(n.id,{x,y,n,b});
  });
  function paint(focus){
    ctx.clearRect(0,0,mapW,mapH);
    for(const {n,x,y,b} of refs.values()){
      const hits=focus && (focus===n.id || n.needs.includes(focus) || refs.get(focus).n.needs.includes(n.id));
      b.classList.toggle('dim',Boolean(focus&&!hits));
      for(const id of n.needs){
        const prev=refs.get(id);
        const active=focus===id||focus===n.id;
        const x0=prev.x+width,y0=prev.y+height/2,x1=x,y1=y+height/2;
        ctx.strokeStyle=active?'#ef622d':focus?'#e3e5e9':prev.n.status==='done'?'#79afa2':'#a8b1bf';
        ctx.lineWidth=active?2.1:1.45;
        ctx.setLineDash(prev.n.status==='done'||active?[]:[4,3]);
        ctx.beginPath();ctx.moveTo(x0,y0);
        if(n.depth>prev.n.depth+1){
          // Route long edges through a free gutter between ranks.
          const lane=13+((n.depth+prev.n.depth)%3)*6;
          ctx.bezierCurveTo(x0+28,y0,x0+12,lane,x0+40,lane);
          ctx.lineTo(x1-35,lane);
          ctx.bezierCurveTo(x1-10,lane,x1-30,y1,x1-4,y1);
        }else ctx.bezierCurveTo(x0+27,y0,x1-27,y1,x1-4,y1);
        ctx.stroke();ctx.setLineDash([]);
        ctx.fillStyle=ctx.strokeStyle;ctx.beginPath();
        ctx.moveTo(x1-5,y1);ctx.lineTo(x1-11,y1-3.6);ctx.lineTo(x1-11,y1+3.6);ctx.fill();
      }
    }
  }
  paint();
  const surface=el('div','surface',plane);
  viewport.append(surface);
  const scaleValue=el('span','scale');
  let zoom=1;
  function resize(){
    const w=viewport.clientWidth;
    if(!w)return;
    const scale=Math.max(.79,Math.min(1.08,(w-10)/mapW))*zoom;
    scaleValue.textContent=Math.round(scale*100)+'%';
    surface.style.width=Math.max(w,mapW*scale)+'px';
    surface.style.height=Math.max(viewport.clientHeight,mapH*scale)+'px';
    plane.style.transform='translate(-50%,-50%) scale('+scale+')';
  }
  const tools=el('div','map-tools');
  for(const [name,title,change] of [['minus','缩小',-.15],['plus','放大',.15],['fit','适应画布',0]]){
    const b=action(icon(name,16),()=>{
      zoom=change?Math.min(1.6,Math.max(.55,zoom+change)):1;
      resize();
      if(!change)viewport.scrollTo(0,0);
    });
    b.title=title;b.setAttribute('aria-label',title);
    tools.append(b);
    if(name==='minus')tools.append(scaleValue);
  }
  area.style.setProperty('--rows',Math.min(rows,4));
  area.append(viewport,tools);
  if(options.space)area.append(nav('/task-space.html?project='+project.id,'map-space',icon('cube',16),'3D 空间'));
  const observer=new ResizeObserver(resize);
  observer.observe(viewport);
  area.cleanup=()=>observer.disconnect();
  return area;
}

export function renderBoard(view,labels,api){
  const {project,tasks,routes=[]}=view;
  const projectId=project.id;
  const key='studio.route.'+projectId;
  const stored=sessionStorage.getItem(key);
  const groups=[...routes.map(r=>({id:r.id,title:r.title,route:r})),
    ...(tasks.some(t=>!t.route)?[{id:'other',title:routes.length?'独立任务':'全部任务'}]:[])];
  const chosen=groups.find(g=>g.id===stored)??groups[0];
  const scoped=tasks.filter(t=>(t.route??'other')===chosen?.id);
  const selected=chosen?.route;
  const board=el('div','work-board');
  const card=el('section','flow-canvas');
  const title=el('div','flow-title',icon('flow',19),el('h2','','任务流'));
  if(groups.length>1){
    const picker=el('select','route-select');
    picker.setAttribute('aria-label','选择开发路线');
    for(const g of groups)picker.add(new Option(g.title,g.id,false,g.id===chosen.id));
    picker.onchange=()=>{sessionStorage.setItem(key,picker.value);api.redraw()};
    title.append(picker);
  }else if(selected)title.append(el('span','crumb',selected.title));
  const progressItems=selected ? layoutGraph(scoped).nodes : scoped;
  const count=progressItems.filter(t=>t.status==='done').length;
  const pct=progressItems.length?Math.floor(count/progressItems.length*100):0;
  const bar=el('progress','route-progress');bar.max=100;bar.value=pct;bar.setAttribute('aria-label','交付进度');
  const numbers=el('div','route-count',bar,el('strong','',String(count)+' / '+progressItems.length),el('span','','节点完成'));
  card.append(el('header','flow-toolbar',title,selected && !selected.launched ?
    el('span','route-count',selected.draft?'等你确认草案':'等待拆解结果'):numbers));
  if(!scoped.length){
    card.append(el('div','canvas-empty',portrait('plan'),el('h2','','这次想做出什么？'),
      el('p','muted','写下目标和验收标准，规划 Agent 会拆成可并行交付的任务。'),
      action('拟定第一条路线',api.create,'primary')));
  }else if(selected?.draft && !selected.launched){
    const draft=el('section','draft',el('h3','','确认拆解 · '+selected.title));
    selected.draft.forEach(step=>draft.append(el('p','',el('strong','',step.title+'　'),step.brief)));
    draft.append(action('编辑并启动',()=>api.edit(selected),'primary'));
    card.append(draft);
  }else{
    let visible=scoped;
    if(scoped.length>25){
      const pivot=scoped.find(t=>['review','failed','returned'].includes(t.status))??scoped.find(t=>inFlight.has(t.status))??scoped[0];
      const connected=scoped.filter(t=>t.id===pivot.id || pivot.needs.some(n=>n.id===t.id)||t.needs.some(n=>n.id===pivot.id));
      visible=connected.length>1?connected:scoped.slice(0,15);
      card.append(nav('#'+projectId+'/tasks','more-tasks','聚焦 '+short(pivot)+' 周边 · 查看全部 '+scoped.length+' 项'));
    }
    card.append(graphPanel(project,visible,labels,api));
  }
  const urgent=tasks.filter(t=>['failed','returned','review'].includes(t.status)).sort((a,b)=>Number(b.status==='review')-Number(a.status==='review'));
  const inbox=el('section','queue',el('header','tray-head',el('h2','','需要你处理'),nav('#'+projectId+'/reviews','all-link','查看全部',icon('arrow',15))));
  for(const t of urgent.slice(0,3)){
    inbox.append(nav('#'+projectId+'/'+t.id,'queue-line',el('span','state '+t.status,labels[t.status]),
      el('strong','',t.title),el('span','code',taskNumber(t)),icon('arrow',16)));
  }
  if(!urgent.length)inbox.append(el('p','muted calm',tasks.length?'当前没有待验收或受阻的任务。':'交付完成后，在这里查看结果。'));
  const people=el('section','team',el('header','tray-head',el('h2','','协作 Agent'),nav('#'+projectId+'/agents','all-link','配置分工',icon('arrow',15))));
  const busy=tasks.filter(t=>['building','checking'].includes(t.status));
  const roster=el('div','agent-roster');
  for(const [role,title] of [['plan','规划'],['work','执行 1'],['work2','执行 2'],['merge','合并'],['qa','验证']]){
    const current=busy.find(t=>roleOf(t)===role);
    const client=api.clients.find(c=>c.id===(current?.provider??view.routing[role]));
    const online=client?.available&&client.enabled;
    const item=el('div','agent-mini',portrait(role),el('strong','',title),
      el('small','client-label',api.agentText(client)),
      current?nav('#'+projectId+'/'+current.id,'working',taskNumber(current)):el('span','',online?'待命':'未接入'));
    item.title=current?.title??roleTitle[role];
    roster.append(item);
  }
  people.append(roster);
  board.append(card,el('div','below',inbox,people));
  return board;
}
