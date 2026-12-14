// The planner and the manual editor use the same dependency format.
// An input index refers to an earlier row, so the resulting graph is acyclic.
export const planSchema = {
  type:'object',additionalProperties:false,required:['summary','steps'],
  properties:{
    summary:{type:'string'},
    steps:{type:'array',items:{
      type:'object',additionalProperties:false,
      required:['title','brief','check','kind','needs'],
      properties:{
        title:{type:'string'},brief:{type:'string'},check:{type:'string'},
        kind:{type:'string',enum:['text','html']},
        needs:{type:'array',items:{type:'integer'}}
      }
    }}
  }
};

export function normalizeSteps(steps) {
  if(!Array.isArray(steps) || steps.length<2 || steps.length>6)
    throw new Error('一条路线需要 2 至 6 项子任务');
  return steps.map((step,i)=>{
    const {title,brief,check,kind,needs=[]}=step??{};
    if(![title,brief,check].every(s=>typeof s==='string' && s.trim()) ||
       title.length>60 || brief.length>2000 || check.length>1000 || !['html','text'].includes(kind))
      throw new Error('子任务 '+(i+1)+' 的标题、目标、验收或交付形式无效');
    if(!Array.isArray(needs) || needs.some(n=>!Number.isInteger(n) || n<1 || n>i))
      throw new Error('子任务只能依赖本路线中排在前面的序号');
    return {title:title.trim(),brief:brief.trim(),check:check.trim(),kind,needs:[...new Set(needs)]};
  });
}

export function agentName(operation,phase,slot) {
  if(phase==='qa')return '独立 QA';
  if(operation==='plan')return '规划 Agent';
  if(operation==='merge')return '合并 Agent';
  return '执行 Agent '+slot;
}

export function routeInstructions(run) {
  const goal='路线目标：'+run.routeGoal;
  if(run.operation==='plan')return [
    goal,'你是任务规划 Agent。只返回指定结构化结果，无须写文件。',
    '将目标拆为 2–4 件可以独立交付的互补工作，标题用简短关键词。尽量让两件工作可以并行。',
    '每件提供 title、brief、check、kind 和 needs。needs 是依赖的前序步骤编号数组，从 1 开始，独立步骤用 []。',
    '用 text 交付精确规格或可复用源码片段，html 交付单页原型。约定统一接口、坐标和风格。最后另有合并和 QA，无需为此创建步骤。',
    '只写当前工作目录可验证的结果，最终格式为 '+run.routeKind+'。'
  ];
  if(run.operation==='merge')return [
    goal,'这是集成交付。下列 task-* 文件是这条路线的各项输入，按标题和编号逐一核对。',
    run.phase==='qa'?'验证最终结果与各项输入和目标的一致性。按给出的验收标准判定，区分程序检查和留给人类的主观审美。'
      :'作为合并 Agent，读取每个输入，解决重复和冲突，产出一份实际可用的完整交付。不得仅列链接或拼接摘要，说明各输入的采用情况。'
  ];
  return [goal,'你是并行执行者，只负责本项交付。其他任务由独立会话处理，合并 Agent 会读取你的实际交付。'];
}
