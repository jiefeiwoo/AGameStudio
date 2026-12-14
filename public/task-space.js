import {agentText} from './agents.js';
import {icon,portrait} from './icons.js';
import {roleOf,statusText,taskNumber} from './workflow.js';

const labels={ready:'待派单',queued:'已排队',blocked:'等前置',building:'执行中',qa_queued:'等待 QA',
  checking:'验证中',review:'待验收',done:'已验收',failed:'受阻',returned:'待修改'};
const groups=[
  ['done','已完成','check'],['active','推进中','play'],['review','待验收','eye'],
  ['failed','需处理','warn'],['waiting','等待前置','clock'],['ready','待领取','flag']
];
const groupOf=task=>{
  if(task.status==='failed'||task.status==='returned')return 'failed';
  if(task.status==='blocked')return 'waiting';
  if(task.status==='ready')return 'ready';
  if(task.status==='done'||task.status==='review')return task.status;
  return 'active';
};
const status=task=>statusText(task,labels);
const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
const defaults={yaw:-.18,pitch:.19,zoom:1};
const symbols=Object.fromEntries(groups.map(([key,,glyph])=>[key,glyph]));

export function buildGraph(tasks){
  const ordered=[...tasks].sort((a,b)=>a.number-b.number);
  const byId=new Set(ordered.map(t=>t.id));
  const edges=[],nodes=[],layers=[],placed=new Map();
  for(const task of ordered){
    const parents=task.needs.filter(n=>byId.has(n.id)).map(n=>n.id);
    const depth=Math.max(0,...parents.map(id=>(placed.get(id)?.depth??-1)+1));
    const caption=Array.from(task.title.split(' · ')[0]).slice(0,12).join('');
    const node={...task,caption,depth,parents,children:[],group:groupOf(task)};
    for(const id of parents){
      edges.push([id,task.id]);
      placed.get(id)?.children.push(task.id);
    }
    (layers[depth]??=[]).push(node);
    nodes.push(node);
    placed.set(node.id,node);
  }
  // Keep siblings sharing prerequisites together, with a stable order across polls.
  for(const [depth,layer] of layers.entries()){
    for(const n of layer){
      n.center=n.parents.reduce((sum,id)=>sum+(placed.get(id)?.y??0),0)/Math.max(1,n.parents.length);
    }
    layer.sort((a,b)=>a.center-b.center||a.number-b.number);
    layer.forEach((n,i)=>{
      const t=layer.length===1 ? .5 : i/(layer.length-1);
      const angle=(n.number*2.4+depth*.67);
      n.z=Math.sin(angle)*.56;
      if(layers.length===1) {
        const distance=layer.length===1?0:Math.sqrt((i+.35)/layer.length);
        n.x=Math.cos(angle)*distance*1.85;
        n.y=Math.sin(angle)*distance*1.42;
        if(!distance)n.z=0;
      }else{
        n.column=(depth/(layers.length-1)-.5)*3.7;
        n.row=(t-.5)*Math.min(2.7,.98*(layer.length-1));
        n.x=n.column+Math.sin(angle)*.145;
        n.y=n.row+Math.cos(angle)*.105;
      }
    });
  }
  return {nodes,edges};
}

export function projectPoint(point,{width,height},{yaw,pitch,zoom}){
  const x=point.x*Math.cos(yaw)-point.z*Math.sin(yaw);
  const z=point.x*Math.sin(yaw)+point.z*Math.cos(yaw);
  const y=point.y*Math.cos(pitch)-z*Math.sin(pitch);
  const depth=point.y*Math.sin(pitch)+z*Math.cos(pitch);
  const scale=zoom*5.6/(5.6-depth);
  return {x:width*(.5+x*scale/5.15),y:height*(.5+y*scale/3.98),depth,scale};
}

export function neighborsOf(graph,id){
  const t=graph.nodes.find(t=>t.id===id);
  return new Set(t?[t.id,...t.parents,...t.children]:[]);
}

export function priority(nodes){
  const rank={failed:0,review:1,active:2,ready:3,waiting:4,done:5};
  return [...nodes].sort((a,b)=>rank[a.group]-rank[b.group] ||
    b.children.length-a.children.length || b.parents.length-a.parents.length || a.number-b.number)[0];
}

function captionWidth(task){
  return [...task.caption].reduce((sum,c)=>sum+(c.charCodeAt(0)>255?15:8),0)+12;
}

// Project the rotating cloud, then separate overlapping screen-space labels.
// Only direct neighbors and search hits retain labels at very high density.
export function layout(graph,size,camera,selected,flat=false,filter=null){
  const {width,height}=size;
  const compact=width<560||height<440;
  const near=neighborsOf(graph,selected);
  const points=graph.nodes.map(task=>{
    const p=projectPoint(flat?{x:task.column??task.x,y:task.row??task.y,z:0}:task,size,flat?{yaw:0,pitch:0,zoom:camera.zoom}:camera);
    const focus=task.id===selected;
    const degree=task.parents.length+task.children.length;
    const weight=focus?4:filter===task.group?3:near.has(task.id)?2:task.group==='failed'||task.group==='review'?1:0;
    const diameter=clamp(Math.round((focus?66:37+Math.min(degree,6)*3.6)*(compact ? .76 : 1)*Math.sqrt(p.scale)),22,focus?82:65);
    const label=clamp(captionWidth(task)+(focus?8:0),compact?54:76,compact?96:150);
    return {...p,id:task.id,weight,diameter,label,focus,caption:true,short:compact&&!focus};
  });
  if(!points.length)return points;
  // Center the cluster, leaving room beneath the lowest row for its labels.
  const extent=points.map(p=>p.x);
  const offset=(width-Math.max(...extent)-Math.min(...extent))/2;
  for(const p of points){
    p.x+=offset;
    if(points.length>1)p.y-=compact?14:21;
  }
  const bounds=(p)=>{
    const margin=p.diameter/2+(p.focus?18:9);
    const side=Math.max(margin,p.label/2+4);
    p.x=clamp(p.x,side,width-side);
    p.y=clamp(p.y,margin,height-margin-(p.focus?55:p.short?26:47));
  };
  const density=width*height/points.length;
  const sparse=density>9000*Math.max(1,camera.zoom);
  for(const p of points){
    if(!sparse && !p.focus){
      p.diameter=Math.min(p.diameter,clamp(Math.sqrt(density)*.44,15,38));
      p.caption=p.weight>=2;
    }
    bounds(p);
  }
  // A spatial grid keeps collision work local, even on projects with many tasks.
  const maxPasses=points.length<30?24:12;
  for(let pass=0;pass<maxPasses;pass++){
    const buckets=new Map();
    let moved=false;
    for(const p of points){
      const gx=Math.floor(p.x/170),gy=Math.floor(p.y/170);
      for(let x=gx-1;x<=gx+1;x++)for(let y=gy-1;y<=gy+1;y++){
        for(const q of buckets.get(x+','+y)??[]){
          const dx=p.x-q.x,dy=p.y-q.y;
          const distance=(p.diameter+q.diameter)/2;
          // On crowded screens give the spheres precedence over secondary labels.
          if(pass>=maxPasses-4){
            const actual=Math.hypot(dx,dy);
            const push=(distance+9-actual)*.56;
            if(push<=0)continue;
            const moveX=actual?dx/actual*push:push;
            const moveY=actual?dy/actual*push:0;
            p.x+=moveX;p.y+=moveY;
            q.x-=moveX;q.y-=moveY;
            bounds(q);bounds(p);moved=true;
            continue;
          }
          const minX=Math.max(distance+17,
            ((p.caption?p.label:p.diameter)+(q.caption?q.label:q.diameter))/2+8);
          const top=dy>0?q:p;
          const clearance=top.focus?78:top.short?43:62;
          const minY=distance+(top.caption?clearance:15);
          const gapX=minX-Math.abs(dx),gapY=minY-Math.abs(dy);
          if(gapX<=.1||gapY<=.1)continue;
          const axis=gapX<gapY && (!flat||Math.abs(dx)>1||compact) ? 'x' : 'y';
          const shift=(axis==='x'?Math.sign(dx||1)*gapX:Math.sign(dy||1)*gapY)*.56;
          p[axis]+=shift;q[axis]-=shift;
          bounds(q);bounds(p);moved=true;
        }
      }
      const key=gx+','+gy;
      if(!buckets.has(key))buckets.set(key,[]);
      buckets.get(key).push(p);
    }
    if(!moved)break;
  }
  const occupied=points.map(p=>({id:p.id,x:p.x,y:p.y,w:p.diameter+12,h:p.diameter+12}));
  for(const p of [...points].sort((a,b)=>b.weight-a.weight||b.depth-a.depth)){
    if(!p.caption)continue;
    const rect={id:p.id,x:p.x,y:p.y+p.diameter/2+(p.focus?42:p.short?23:32),w:p.label,h:p.short?24:42};
    if(!p.focus && occupied.some(other=>other.id!==p.id&&Math.abs(other.x-rect.x)<(other.w+rect.w)/2 &&
      Math.abs(other.y-rect.y)<(other.h+rect.h)/2))p.caption=false;
    else occupied.push(rect);
  }
  return points;
}

export function match(t,q){
  return !q||[t.title,taskNumber(t),String(t.number),t.agent??''].join(' ').toLowerCase().includes(q.toLowerCase());
}

// Measure nearby nodes along the link's local axis. Pick the gentlest arc
// clearing the spheres and their captions, including long links across ranks.
function edgeBend(points,a,b,length,flat){
  const natural=flat?0:clamp((b.depth-a.depth)*length*.09,-30,30);
  const ux=(b.x-a.x)/length,uy=(b.y-a.y)/length;
  const obstacles=[];
  function obstacle(x,y,radius,weight){
    const dx=x-a.x,dy=y-a.y;
    const t=(dx*ux+dy*uy)/length;
    if(t<=0||t>=1)return;
    const across=dy*ux-dx*uy;
    if(Math.abs(across)<radius+85)obstacles.push({across,ratio:2*t*(1-t),radius,weight});
  }
  for(const p of points){
    if(p===a||p===b)continue;
    obstacle(p.x,p.y,p.diameter/2+(p.focus?20:11),6);
    if(p.caption)obstacle(p.x,p.y+p.diameter/2+(p.focus?42:p.short?23:32),
      Math.abs(uy)*p.label/2+Math.abs(ux)*(p.short?12:21),1);
  }
  let best=natural,score=Infinity;
  for(const bend of [natural,42,-42,82,-82,126,-126,164,-164]){
    if(bend!==natural && Math.abs(bend)>length*.58)continue;
    let cost=Math.abs(bend-natural)*.07;
    for(const o of obstacles){
      cost+=Math.max(0,o.radius-Math.abs(o.across-o.ratio*bend))*o.weight;
    }
    if(cost<score){score=cost;best=bend}
    if(!cost)break;
  }
  return best;
}

function drawEdge(ctx,a,b,highlight,muted,flat,points){
  const dx=b.x-a.x,dy=b.y-a.y;
  const length=Math.hypot(dx,dy);
  const start=a.diameter/2+(a.focus?17:7);
  const stop=b.diameter/2+(b.focus?17:7);
  if(length<=start+stop+3)return;
  const angle=Math.atan2(dy,dx);
  const line=length-start-stop;
  const bend=points.length<=70||highlight?edgeBend(points,a,b,length,flat):0;
  ctx.save();
  ctx.translate(a.x,a.y);
  ctx.rotate(angle);
  ctx.translate(start,0);
  ctx.strokeStyle=highlight?(b.focus?'#567097':'#e17b44'):'#a9b7ca';
  ctx.globalAlpha=muted ? .17 : highlight ? 1 : .65;
  ctx.lineWidth=highlight?2:1.25;
  ctx.beginPath();ctx.moveTo(0,0);
  ctx.quadraticCurveTo(line/2,bend,line,0);
  ctx.stroke();
  const arrow=highlight?8:5.5;
  ctx.translate(line*.69,2*.69*.31*bend);
  ctx.rotate(Math.atan2(-.76*bend,line));
  ctx.fillStyle=ctx.strokeStyle;ctx.beginPath();ctx.moveTo(arrow*.65,0);
  ctx.lineTo(-arrow*.55,-arrow*.52);ctx.lineTo(-arrow*.55,arrow*.52);ctx.closePath();ctx.fill();
  ctx.restore();
}

function el(tag,cls,...children){
  const element=document.createElement(tag);
  element.className=cls;
  element.append(...children.filter(child=>child!=null));
  return element;
}
function button(cls,fn,...children){
  const b=el('button',cls,...children);
  b.type='button';
  b.addEventListener('click',fn);
  return b;
}
function link(href,cls,...children){
  const a=el('a',cls,...children);
  a.href=href;
  return a;
}
const $=id=>document.getElementById(id);
async function read(url){
  const r=await fetch(url);
  if(!r.ok)throw new Error('无法读取项目，请检查工作台连接');
  return r.json();
}

async function mount(){
  for(const item of document.querySelectorAll('[data-icon]'))item.append(icon(item.dataset.icon));
  const url=new URL(location.href);
  const scene=$('scene'),canvas=$('links'),ctx=canvas.getContext('2d'),layer=$('nodes');
  const search=$('find'),results=$('results');
  const camera={...defaults},elements=new Map();
  const stages=new Map();
  let model=buildGraph([]),shown=model,selected=url.searchParams.get('task');
  let filter=null,flat=false,local=false,size,frame,drag,signature,focusVersion=0,polling=false;
  let project=url.searchParams.get('project');
  let base,endpoint;
  function draw(){
    frame=null;
    if(!size||!size.width||!size.height)return;
    const {width,height,dpr}=size;
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,width,height);
    const adjacent=neighborsOf(shown,selected);
    const points=layout(shown,size,camera,selected,flat,filter);
    const positions=new Map(points.map(p=>[p.id,p]));
    const query=search.value.trim();
    const matches=new Set(shown.nodes.filter(t=>(!filter||t.group===filter)&&match(t,query)).map(t=>t.id));
    const drawLinks=highlight=>{
      for(const [a,b] of shown.edges){
        const connected=a===selected||b===selected;
        if(connected!==highlight)continue;
        const faded=(filter||query)&&!matches.has(a)&&!matches.has(b);
        drawEdge(ctx,positions.get(a),positions.get(b),connected,faded,flat,points);
      }
    };
    drawLinks(false);drawLinks(true);
    for(const [id,b] of elements){
      const p=positions.get(id);
      b.hidden=!p;
      if(!p)continue;
      b.style.left=p.x+'px';b.style.top=p.y+'px';
      b.style.setProperty('--diameter',p.diameter+'px');
      b.style.setProperty('--label-width',p.label+'px');
      b.style.zIndex=p.focus?'100':String(25+Math.round(p.depth*5)+p.weight*10);
      b.classList.toggle('far',adjacent.size>1&&!adjacent.has(id)&&!filter&&!query);
      b.classList.toggle('dim',!matches.has(id));
      b.classList.toggle('no-caption',!p.caption);
      b.classList.toggle('short',p.short);
      b.setAttribute('aria-pressed',String(p.focus));
    }
    $('zoom').textContent=Math.round(camera.zoom*100)+'%';
    $('zoom-out').disabled=camera.zoom<=.65;
    $('zoom-in').disabled=camera.zoom>=1.8;
  }
  function schedule(){if(frame==null)frame=requestAnimationFrame(draw)}
  function resize(){
    const {width,height}=scene.getBoundingClientRect();
    const dpr=Math.min(devicePixelRatio||1,2);
    size={width,height,dpr};
    canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);
    schedule();
  }
  function summary(){
    const total=model.nodes.length;
    const counts=new Map(groups.map(([g])=>[g,model.nodes.filter(t=>t.group===g).length]));
    const done=counts.get('done'),percent=total?Math.round(done/total*100):0;
    $('percent').textContent=percent+'%';
    $('progress').style.setProperty('--complete',percent+'%');
    $('progress').setAttribute('aria-valuenow',String(percent));
    $('complete').textContent='已完成 '+done+' / '+total+' 项任务';
    const filters=[];
    for(const [g,title] of groups){
      const count=counts.get(g);
      if(!count)continue;
      const caption=g==='ready'&&model.nodes.some(t=>t.group==='ready'&&!t.route)?'可派单':title;
      const chip=button('filter '+g,()=>{
        const reset=filter===g;
        filter=reset?null:g;
        search.value='';results.hidden=true;
        local=false;
        choose(reset?selected:priority(model.nodes.filter(t=>t.group===g)).id);
      },el('span','dot'),caption+' '+count);
      chip.dataset.group=g;
      chip.setAttribute('aria-pressed',String(filter===g));
      filters.push(chip);
    }
    $('filters').replaceChildren(...filters);
    if(filter&&!counts.get(filter))filter=null;
  }
  function updateView(){
    const near=neighborsOf(model,selected);
    if(near.size<2)local=false;
    shown=local?buildGraph(model.nodes.filter(t=>near.has(t.id))):model;
    const count=shown.nodes.length+' 项任务 · '+shown.edges.length+' 条依赖';
    $('counts').textContent=local?'关联范围 · '+count:count;
    $('scope').disabled=near.size<2;
    $('scope').setAttribute('aria-pressed',String(local));
    $('scope').replaceChildren(icon('scope',16),local?'全部任务':'只看关联');
    for(const chip of $('filters').children)chip.setAttribute('aria-pressed',String(chip.dataset.group===filter));
    $('flat').setAttribute('aria-pressed',String(flat));
    $('orbit').setAttribute('aria-pressed',String(!flat));
    $('left').disabled=$('right').disabled=flat;
    scene.classList.toggle('flat',flat);
    $('hint').textContent=flat?'前置 → 后续 · 滚轮缩放':'拖动旋转 · 滚轮缩放';
    schedule();
  }
  function choose(id,focus=false){
    const task=model.nodes.find(t=>t.id===id);
    if(!task)return;
    if(filter!==task.group)filter=null;
    selected=id;
    url.searchParams.set('task',id);
    history.replaceState(null,'',url);
    updateView();
    if(focus){
      const b=elements.get(id);
      b.hidden=false;b.focus({preventScroll:true});
    }
    details(task);
  }
  function go(id){
    filter=null;search.value='';results.hidden=true;
    choose(id,true);
  }
  function details(task){
    const version=++focusVersion;
    const path=base+'/'+task.id;
    const target=$('details');
    const jump=$('jump');
    jump.hidden=false;
    jump.className=task.group;
    jump.replaceChildren(el('span','dot'),el('strong','',taskNumber(task)+' · '+task.caption),
      el('small','',status(task)+' · 查看详情'),icon('arrow',16));
    const head=el('div','task-head',
      el('p','number',taskNumber(task),'　/　',el('span','',stages.get(task.stage)??'')),
      el('span','badge '+task.group,el('span','dot'),status(task)));
    const title=el('h2','',task.title.split(' · ')[0]);
    const byline=el('div','byline');
    if(task.agent)byline.append(portrait(task.agent==='独立 QA'?'qa':roleOf(task)),task.agent,' · ');
    if(task.provider)byline.append(agentText(meta.agents.find(c=>c.id===task.provider))+' · ');
    byline.append(task.kind==='html'?'可试玩原型':'文本交付',' · V'+task.revision);
    const subtitle=task.title.split(' · ').slice(1).join(' · ');
    target.replaceChildren(head,title,byline);
    if(subtitle)target.append(el('p','meta-copy',subtitle));
    const media=el('div','');
    target.append(media);
    if(task.kind==='html'&&['done','review','returned','failed'].includes(task.status)){
      read(endpoint+'/tasks/'+task.id).then(data=>{
        if(version!==focusVersion)return;
        const build=data.runs.find(r=>r.phase==='build'&&r.status==='passed'&&r.revision===task.revision);
        if(!build)return;
        const preview=el('iframe','');
        preview.title='交付预览 · '+task.caption;
        preview.sandbox='allow-scripts';preview.tabIndex=-1;
        preview.src='/artifact/'+project+'/'+task.id+'/'+build.id;
        const a=link(path,'preview',preview,el('span','',icon('external',15)));
        a.setAttribute('aria-label','打开 '+task.caption+' 的完整交付');
        media.append(a);
      }).catch(()=>{if(version===focusVersion)media.textContent='预览暂不可用'});
    }
    if(task.issue){
      const issue=task.issue.split(/\n\s*\n/)[0];
      target.append(el('section','detail-section issue',el('h3','','受阻原因'),
        el('p','meta-copy',issue.length>165?issue.slice(0,164)+'…':issue)));
    }
    const goal=task.status==='review'?task.checkText:task.issue?null:task.brief;
    if(goal)target.append(el('section','detail-section',el('h3','',task.status==='review'?'验收标准':'任务目标'),
      el('p','meta-copy',goal.length>123?goal.slice(0,122)+'…':goal)));
    const cta=task.status==='review'?'进入验收与标注':task.group==='failed'?'查看问题与修订':task.group==='done'?'查看交付':'打开任务详情';
    target.append(link(path,'action '+(task.status==='review'?'accept':''),cta,icon('arrow',17)));
    if(task.godot){
      const g=task.godot;
      const proof=link('/godot/'+project+'/'+task.id+'/'+g.run,'proof-link',
        'Godot '+(g.passed?'通过':'受阻')+' · '+g.checks+' 项断言',icon('external',14));
      proof.target='_blank';proof.rel='noopener';
      target.append(el('section','proof',proof));
    }
    const byId=new Map(model.nodes.map(n=>[n.id,n]));
    for(const [ids,before] of [[task.parents,true],[task.children,false]]){
      if(!ids.length)continue;
      const neighbors=ids.map(i=>byId.get(i));
      const done=neighbors.filter(n=>n.group==='done').length;
      const section=el('section','relations',el('div','relation-heading',
        el('h3',before?'incoming':'outgoing',icon('arrow',17),before?'前置任务':'后续任务'),
        el('span','',before?done+' / '+ids.length+' 已完成':ids.length+' 项')));
      for(const n of neighbors){
        const b=button('neighbor '+n.group,()=>go(n.id),
          el('span','node-sign',icon(symbols[n.group],14)),el('strong','',n.caption),
          el('small','',status(n)),icon('chevron',14));
        b.title=taskNumber(n)+' · '+n.title;
        section.append(b);
      }
      target.append(section);
    }
    if(!task.parents.length&&!task.children.length)
      target.append(el('p','relations muted','独立任务，暂无前置或后续依赖。'));
    $('inspector').scrollTop=0;
  }
  function searchTasks(){
    const q=search.value.trim();
    if(!q){results.hidden=true;schedule();return}
    const hits=model.nodes.filter(t=>match(t,q));
    const exact=hits.find(t=>String(t.number)===q||taskNumber(t).toLowerCase()===q.toLowerCase());
    if(exact)hits.unshift(...hits.splice(hits.indexOf(exact),1));
    results.replaceChildren();
    results.hidden=false;
    if(!hits.length)results.append(el('p','','没有匹配的任务'));
    for(const row of hits.slice(0,25)){
      results.append(button('search-result '+row.group,()=>{
        local=false;go(row.id);
      },el('span','dot'),el('span','number',taskNumber(row)),el('strong','',row.title),el('small','',status(row))));
    }
    if(hits.length>25)results.append(el('p','','显示前 25 项，输入编号可精确定位。'));
    schedule();
  }
  function buildNodes(){
    const valid=new Set(model.nodes.map(t=>t.id));
    for(const [id,b] of elements)if(!valid.has(id)){b.remove();elements.delete(id)}
    for(const task of model.nodes){
      let b=elements.get(task.id);
      if(!b){
        b=button('',()=>go(task.id));
        elements.set(task.id,b);
        layer.append(b);
      }
      b.className='orb-button '+task.group;
      b.title=taskNumber(task)+' · '+task.title+' · '+status(task);
      b.setAttribute('aria-label',b.title);
      b.replaceChildren(el('span','orb',icon(symbols[task.group],22)),
        el('span','orb-caption',el('strong','',task.caption),el('small','',status(task))));
    }
    const next=valid.has(selected)?selected:priority(model.nodes)?.id;
    summary();
    $('empty').hidden=Boolean(next);
    if(next)choose(next);
    else{
      $('jump').hidden=true;
      $('empty').textContent='在任务编排中创建第一条路线';
      $('details').replaceChildren(link(base,'action','前往任务编排',icon('arrow')));
      updateView();
    }
  }
  async function refresh(){
    if(polling)return;
    polling=true;
    try{
      const data=await read(endpoint);
      const version=JSON.stringify(data.tasks);
      if(signature!==version){
        model=buildGraph(data.tasks);
        buildNodes();
        signature=version;
        if(!results.hidden)searchTasks();
      }else if($('counts').dataset.error)updateView();
      delete $('counts').dataset.error;
    }catch(error){
      $('counts').textContent=error.message;
      $('counts').dataset.error='true';
    }finally{polling=false}
  }
  function zoom(delta){
    camera.zoom=clamp(Number((camera.zoom+delta).toFixed(2)),.65,1.8);
    schedule();
  }
  function mode(value){
    flat=value;Object.assign(camera,defaults);updateView();
  }
  $('jump').onclick=()=>{
    $('inspector').focus({preventScroll:true});
    $('inspector').scrollIntoView({block:'start'});
  };
  $('orbit').onclick=()=>mode(false);
  $('flat').onclick=()=>mode(true);
  $('scope').onclick=()=>{
    local=!local;filter=null;search.value='';results.hidden=true;
    Object.assign(camera,defaults);updateView();
  };
  $('left').onclick=()=>{camera.yaw-=.28;schedule()};
  $('right').onclick=()=>{camera.yaw+=.28;schedule()};
  $('zoom-in').onclick=()=>zoom(.15);
  $('zoom-out').onclick=()=>zoom(-.15);
  $('reset').onclick=()=>{Object.assign(camera,defaults);schedule()};
  search.oninput=()=>{filter=null;updateView();searchTasks()};
  search.onfocus=searchTasks;
  search.onkeydown=e=>{
    if(e.key==='Enter'&&!e.isComposing)results.querySelector('button')?.click();
    if(e.key==='ArrowDown'){e.preventDefault();results.querySelector('button')?.focus()}
  };
  results.onkeydown=e=>{
    if(!['ArrowUp','ArrowDown'].includes(e.key))return;
    e.preventDefault();
    const next=e.key==='ArrowUp'?e.target.previousElementSibling:e.target.nextElementSibling;
    if(next?.tagName==='BUTTON')next.focus();
    else if(e.key==='ArrowUp')search.focus();
  };
  const dismiss=()=>{results.hidden=true;search.value='';schedule()};
  document.addEventListener('pointerdown',e=>{if(!e.target.closest('.search-wrap')&&!results.hidden)dismiss()});
  document.addEventListener('keydown',e=>{
    if(e.key==='/'&&e.target!==search&&!e.ctrlKey&&!e.altKey&&!e.metaKey){
      e.preventDefault();search.focus();
    }
    if(e.key==='Escape'){dismiss();filter=null;local=false;updateView()}
  });
  scene.addEventListener('wheel',e=>{
    if(e.ctrlKey||e.metaKey)return;
    e.preventDefault();
    zoom(-Math.sign(e.deltaY)*.1);
  },{passive:false});
  scene.onpointerdown=e=>{
    if(flat||e.button!==0||e.target.closest('button'))return;
    drag={x:e.clientX,y:e.clientY,id:e.pointerId};
    scene.setPointerCapture(e.pointerId);scene.classList.add('dragging');
  };
  scene.onpointermove=e=>{
    if(!drag||e.pointerId!==drag.id)return;
    camera.yaw+=(e.clientX-drag.x)*.007;
    camera.pitch=clamp(camera.pitch+(e.clientY-drag.y)*.006,-1.18,1.18);
    drag.x=e.clientX;drag.y=e.clientY;schedule();
  };
  scene.onlostpointercapture=()=>{drag=null;scene.classList.remove('dragging')};
  new ResizeObserver(resize).observe(scene);
  resize();
  const meta=await read('/api/meta');
  for(const [key,name] of meta.stages)stages.set(key,name);
  const current=meta.projects.find(p=>p.id===project)??meta.projects.at(-1);
  if(!current){
    $('project').replaceChildren(new Option('暂无项目',''));
    $('counts').textContent='请先在工作台创建项目';
    $('details').replaceChildren(link('/','action','前往任务编排',icon('arrow')));
    return;
  }
  project=current.id;
  url.searchParams.set('project',project);
  base='/#'+project;endpoint='/api/projects/'+project;
  document.title=current.name+' · 任务空间';
  $('project').replaceChildren(...meta.projects.map(p=>new Option(p.name,p.id,false,p.id===project)));
  $('project').onchange=e=>{location.href='/task-space.html?project='+e.target.value};
  $('back').href=base;$('task-list').href=base+'/tasks';$('review-list').href=base+'/reviews';
  await refresh();
  setInterval(()=>{if(!document.hidden)refresh()},4500);
}
if(typeof document!=='undefined')mount().catch(error=>{$('counts').textContent=error.message});
