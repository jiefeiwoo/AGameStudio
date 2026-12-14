import {portrait} from './icons.js';

const drafts=new Map();
const jobs=[
  ['plan','规划','拆解路线'],
  ['work','执行 1','开发与独立任务'],
  ['work2','执行 2','并行开发'],
  ['merge','合并','整合交付'],
  ['qa','验证','独立 QA']
];
const tagline={codex:'Codex CLI',claude:'Claude Code CLI',workbuddy:'桌面版内置 CLI',codebuddy:'腾讯 CodeBuddy CLI','minimax-cli':'CodeBuddy 模型'};
const badges={codex:'CX',claude:'CL',workbuddy:'WB',codebuddy:'CB','minimax-cli':'M','minimax-api':'M','openai-api':'AI','anthropic-api':'A'};
export function agentText(client){
  if(!client)return '未选择';
  return client.name+(client.kind==='api'?' API':client.id==='minimax-cli'?' · CodeBuddy':'');
}
export const connected=c=>c.enabled&&c.available;

export function agentPanel(meta,view,api){
  const {node,button,request,refresh,notice,show,input,select}=api;
  const enabled=meta.agents.filter(connected);
  const project=view?.project;
  const root=node('div','agent-page');
  const devices=node('section','panel agent-devices');
  const rows=node('div','device-list');
  const feedback=node('p','agent-feedback');
  feedback.setAttribute('role','status');
  const kind=sessionStorage.getItem('studio.agent.kind')==='api'?'api':'cli';
  function tab(value,caption){
    const b=button(caption,'',()=>{
      sessionStorage.setItem('studio.agent.kind',value);
      paint(value);
    });
    b.dataset.kind=value;
    return b;
  }
  const tabs=node('div','segmented agent-tabs',tab('cli','本机 CLI'),tab('api','专属 API'));
  async function update(b,action,payload,working){
    if(b.disabled)return;
    const original=b.textContent;
    b.disabled=true;
    b.setAttribute('aria-busy','true');
    b.textContent=working;
    feedback.textContent=working;
    try{
      const result=await request('/api/agents/'+action,payload);
      if(action==='test')notice(result.message,!result.ok);
      else if(action==='scan')notice('检测完成，登录状态可通过测试连接确认');
      else notice(payload.enabled?'已启用，可分配给项目角色':'已停用，新任务将等待重新分配');
      await refresh(true);
    }catch(error){
      feedback.textContent=error.message;
      notice(error.message,true);
    }finally{
      b.disabled=false;b.removeAttribute('aria-busy');b.textContent=original;
    }
  }
  const scan=button('重新检测','secondary',()=>update(scan,'scan',{},'检测中…'));
  devices.append(node('header','agent-heading',tabs,scan),rows,feedback);
  function configureKey(client){
    const key=input('key','专属 API Key',{required:!client.available,max:1024});
    const value=key.querySelector('input');
    value.type='password';value.autocomplete='off';value.spellcheck=false;
    value.placeholder=client.available?'已配置，留空沿用当前 Key':'粘贴服务商提供的 API Key';
    const region=client.id==='minimax-api'?select('region','服务区域',[
      ['cn','中国大陆 · api.minimaxi.com'],['global','国际 · api.minimax.io']
    ],client.region):null;
    const fields=[region,input('model','模型 ID',{value:client.model}),key,
      node('p','muted form-hint','输入的 Key 只保存在工作台进程内存中，停止服务后清除。长期使用可在启动前设置环境变量 '+client.env+'。')].filter(Boolean);
    if(client.keySource==='session'){
      const forget=button('清除本次 Key 并停用','forget-key',async()=>{
        try{
          await request('/api/agents/configure',{id:client.id,forget:true,enabled:false});
          document.getElementById('dialog').close();
          await refresh(true);
        }catch(e){notice(e.message,true)}
      });
      fields.push(forget);
    }
    show('配置 '+agentText(client),fields,'保存并启用',data=>{
      return request('/api/agents/configure',{id:client.id,enabled:true,
        model:data.get('model').trim(),region:data.get('region')||undefined,key:data.get('key').trim()||undefined});
    });
  }
  function clientRow(client){
    const apiMode=client.kind==='api';
    const enabled=connected(client);
    const options=node('div','device-actions');
    const text=client.check?.ok?'已连通':client.check?'连接失败':client.available?
      (apiMode?'已配置':'已检测'):(apiMode?'待配置':'未检测');
    const state=node('span','device-status '+(client.check?.ok?'verified':client.check?'fault':client.available?'seen':''),text);
    const subtitle=apiMode?[client.model,client.keySource==='env'?'环境变量':client.keySource==='session'?'本次会话':''].filter(Boolean).join(' · '):
      [tagline[client.id],client.model??(client.version?'v'+client.version:'')].filter(Boolean).join(' · ');
    if(apiMode)options.append(button(client.available?'设置':'配置 Key','device-edit',()=>configureKey(client)));
    if(client.available){
      const test=button('测试连接','device-edit',()=>update(test,'test',{id:client.id},'测试中…'));
      test.setAttribute('aria-label','测试连接 '+agentText(client));
      test.title='发送一条固定探测消息，可能消耗少量模型额度';
      if(client.testing){
        test.disabled=true;
        test.textContent='测试中…';
      }
      options.append(test);
    }
    if(client.available||client.enabled){
      const toggle=button(enabled?'已启用':client.enabled?'停用':'启用','enable-client',()=>{
        update(toggle,'configure',{id:client.id,enabled:!client.enabled},'保存中…');
      });
      toggle.setAttribute('aria-pressed',String(client.enabled));
      toggle.setAttribute('aria-label',(client.enabled?'停用 ':'启用 ')+agentText(client));
      options.append(toggle);
    }
    const badge=node('span','device-badge '+client.id,badges[client.id]);
    badge.setAttribute('aria-hidden','true');
    const row=node('article','device-row',badge,node('div','device-desc',
      node('div','device-title',node('strong','',client.name),state),node('small','',subtitle)),options);
    if(client.check&&!client.check.ok)row.append(node('p','agent-error',client.check.message));
    if(!client.available&&!apiMode)row.append(node('p','device-note',client.hint));
    return row;
  }
  function paint(value){
    for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.dataset.kind===value));
    scan.hidden=value==='api';
    rows.replaceChildren(...meta.agents.filter(c=>c.kind===value).map(clientRow));
    feedback.textContent=(value==='cli'?'沿用本机登录。':'API 支持内容生成和静态审阅。')+'测试连接会发送一条固定消息，可能消耗少量额度。';
  }
  paint(kind);
  const team=node('section','panel agent-team');
  if(!project){
    team.append(node('h2','','创建第一支团队'),node('div','team-portraits',...jobs.map(([role])=>portrait(role))),
      node('p','muted','先启用一个执行端。创建项目时选择默认执行端，之后可以为每个岗位单独分配。'),
      button('创建项目','primary',api.createProject));
  }else{
    const form=node('form','team-roles');
    const fields=[];
    const hint=node('p','team-hint','');
    hint.setAttribute('role','status');
    const save=button('保存分工','primary',()=>form.requestSubmit());
    for(const [key,name,desc] of jobs){
      const pending=drafts.get(project.id)?.[key];
      const selected=enabled.some(c=>c.id===pending)?pending:view.routing[key];
      const dropdown=node('select','');
      dropdown.name=key;dropdown.required=true;
      dropdown.setAttribute('aria-label',name+'执行端');
      const missing=!enabled.some(c=>c.id===selected);
      if(missing){
        const fallback=meta.agents.find(c=>c.id===selected);
        dropdown.add(new Option(agentText(fallback)+' · 未启用',''));
      }
      for(const client of enabled)dropdown.add(new Option(agentText(client),client.id));
      dropdown.value=missing?'':selected;
      fields.push(dropdown);
      form.append(node('label','job-choice',portrait(key),node('span','',node('strong','',name),node('small','',desc)),dropdown));
    }
    const setAll=node('select','assign-all');
    setAll.setAttribute('aria-label','统一设置执行端');
    setAll.add(new Option('统一设置…',''));
    for(const client of enabled)setAll.add(new Option(agentText(client),client.id));
    const sync=()=>{
      const missing=fields.some(f=>!f.value);
      save.disabled=missing||fields.every(f=>f.value===view.routing[f.name]);
      hint.textContent=missing?'请启用所需执行端，或重新分配未接入的岗位。':'保存后从下一次领取开始生效。最多并行执行两项任务。';
    };
    setAll.onchange=()=>{
      if(!setAll.value)return;
      for(const field of fields)field.value=setAll.value;
      setAll.value='';sync();
    };
    form.onchange=()=>{
      sync();
      if(save.disabled)drafts.delete(project.id);
      else drafts.set(project.id,Object.fromEntries(new FormData(form)));
    };
    form.onsubmit=async e=>{
      e.preventDefault();save.disabled=true;
      try{
        await request('/api/projects/'+project.id+'/agents',Object.fromEntries(new FormData(form)));
        drafts.delete(project.id);
        notice('已保存「'+project.name+'」的分工');
        await refresh(true);
      }catch(error){sync();hint.textContent=error.message}
    };
    team.append(node('header','agent-heading',node('h2','','项目分工'),setAll),form,hint,save);
    sync();
  }
  const foot=node('details','agent-guide',node('summary','','接入说明与登录方式'),
    ...meta.agents.filter(c=>c.kind==='cli').map(c=>node('p','',node('strong','',c.name+'　'),c.hint)),
    node('p','','Codex 可在任务目录中执行命令和验证文件。其他执行端返回文本或 HTML，由工作台写入文件，QA 只做静态审阅。各项目单独分配执行端。停用会暂停所有项目中分配给它的新任务。任务输入和前置交付会发送给所选服务。'));
  devices.append(foot);
  root.append(devices,team);
  return root;
}
