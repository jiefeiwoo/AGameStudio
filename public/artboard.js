import {icon} from './icons.js';

export function artboard({task,runs,annotations=[]},api){
  const {node,button,show,input,request,notice}=api;
  const builds=runs.filter(r=>r.phase==='build'&&r.status==='passed');
  if(!builds.length)return null;
  const latest=builds[0];
  const endpoint='/api/projects/'+task.project+'/tasks/'+task.id;
  const shell=node('section','panel artboard');
  const revision=node('select','revision');
  revision.setAttribute('aria-label','交付版本');
  for(const r of builds)revision.add(new Option('V'+r.revision,r.id));
  const frame=node('div','art-frame');
  const sidebar=node('aside','mark-list');
  const markButton=button('','secondary',()=>setMode(!marking));
  const instructions=node('div','mark-tip');
  const open=node('a','button open-preview',icon('external',16),'单独打开');
  open.target='_blank';open.rel='noopener';
  const toolbar=node('header','art-head',node('div','actions',node('h2','','交付预览'),revision),
    node('div','actions',markButton,open));
  shell.append(toolbar,node('div','art-body',frame,sidebar));
  let marking=false,current,overlay,renderIndex=0;
  const html=task.kind==='html';
  function setMode(mode){
    marking=mode;
    frame.classList.toggle('marking',mode);
    markButton.setAttribute('aria-pressed',String(mode));
    markButton.replaceChildren(icon(mode?'play':'pin',16),mode?(html?'继续试玩':'结束标注'):'添加标注');
    instructions.textContent=mode?(html?'点击画面定位修改点':'点击对应文本行留下意见'):'';
  }
  function propose(anchor){
    const caption=anchor.line?'第 '+anchor.line+' 行':'左 '+Math.round(anchor.x*100)+'% · 顶 '+Math.round(anchor.y*100)+'%';
    const version=current.revision;
    show('添加标注 · V'+version,[node('p','muted',caption),input('comment','这里需要如何修改？',{area:true,max:450})],
      '保存标注',fields=>request(endpoint+'/annotate',{revision:version,anchor,comment:fields.get('comment')}));
  }
  async function display(){
    const index=++renderIndex;
    current=builds.find(b=>b.id===revision.value);
    const editable=current.revision===task.revision && task.status==='review';
    const marks=annotations.filter(m=>m.revision===current.revision);
    frame.replaceChildren();sidebar.replaceChildren(node('h3','','修订标注 · '+marks.length),instructions);
    open.href='/artifact/'+task.project+'/'+task.id+'/'+current.id;
    markButton.hidden=!editable;
    setMode(false);
    const targets=[];
    if(html){
      const iframe=node('iframe','');
      iframe.sandbox='allow-scripts';
      iframe.title=task.title+' 交付预览';
      iframe.src=open.href;
      overlay=node('button','markup-overlay');
      overlay.type='button';
      overlay.setAttribute('aria-label','点击标注，键盘确认可标记中心');
      overlay.onclick=event=>{
        const rect=overlay.getBoundingClientRect();
        propose({x:event.detail?(event.clientX-rect.left)/rect.width:.5,
          y:event.detail?(event.clientY-rect.top)/rect.height:.5,
          width:Math.round(rect.width),height:Math.round(rect.height)});
      };
      frame.append(iframe,overlay);
      marks.forEach((m,i)=>{
        const pin=button(String(i+1),'pin',()=>targets[i]?.focus());
        pin.style.left=m.anchor.x*100+'%';
        pin.style.top=m.anchor.y*100+'%';
        pin.title=m.comment;
        frame.append(pin);
      });
    }else{
      const reader=node('div','reader',node('p','muted','正在打开交付…'));
      frame.append(reader);
      try{
        const response=await fetch(open.href);
        if(!response.ok)throw new Error('当前版本无法读取，请核对交付记录');
        const text=await response.text();
        if(index!==renderIndex)return;
        const lines=text.split(/\r?\n/);
        const fragment=document.createDocumentFragment();
        lines.forEach((text,i)=>{
          const row=node('div','text-line',node('small','',String(i+1)),node('span','',text||' '));
          row.id='review-line-'+(i+1);
          if(marks.some(m=>m.anchor.line===i+1))row.classList.add('annotated');
          if(editable){
            row.onclick=()=>{if(marking)propose({line:i+1})};
          }
          fragment.append(row);
        });
        reader.replaceChildren(fragment);
      }catch(error){reader.replaceChildren(node('p','error',error.message))}
    }
    if(!marks.length)sidebar.append(node('p','muted',editable?(html?'点「添加标注」，再选择画面中的修改位置。':'点「添加标注」，再选择要修改的文字行。'):'该版本没有修订标注。'));
    marks.forEach((m,i)=>{
      const location=m.anchor.line?'第 '+m.anchor.line+' 行':'左 '+Math.round(m.anchor.x*100)+'% · 顶 '+Math.round(m.anchor.y*100)+'%';
      const target=button((i+1)+'　'+location,'mark-locate',()=>{
        if(html)frame.querySelectorAll('.pin')[i].focus();
        else document.getElementById('review-line-'+m.anchor.line)?.scrollIntoView({block:'center'});
      });
      targets.push(target);
      const item=node('article','annotation',target,node('p','preline',m.comment));
      if(editable)item.append(button('移除','remove',async()=>{
        try{await request(endpoint+'/unmark',{revision:current.revision,mark:m.id});await api.refresh(true)}
        catch(error){notice(error.message,true)}
      }));
      sidebar.append(item);
    });
    if(editable){
      if(!html)sidebar.append(button('按行号标注','secondary',()=>{
        show('按行号标注',[input('line','行号',{max:7}),input('comment','修改意见',{max:450,area:true})],'保存标注',
          data=>request(endpoint+'/annotate',{revision:task.revision,anchor:{line:Number(data.get('line'))},comment:data.get('comment')}));
      }));
      sidebar.append(button('提交修订','secondary',()=>{
        show('提交修订 · V'+current.revision,[
          node('p','muted','把本版 '+marks.length+' 条标注和补充说明一起交给 Agent，自动生成新版本。'),
          input('feedback','补充说明',{max:1800,area:true,required:!marks.length})
        ],'提交并重新制作',fields=>request(endpoint+'/revise',{revision:task.revision,feedback:fields.get('feedback')}));
      }));
      sidebar.append(button('验收通过','primary',()=>api.accept(marks.length)));
      if(!marks.length)sidebar.append(button('仅退回，暂缓派单','remove',api.sendBack));
    }
  }
  revision.onchange=display;
  display();
  return shell;
}
