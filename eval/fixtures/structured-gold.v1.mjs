/** Hand-authored fictional rubric, never derived from a user's conversation. */
const target=(side,category,label,evidence_ids,extra={})=>({side,category,label,aliases:[label],evidence_ids,...extra});
function fixture(id,title,messages,required,{forbidden=[],optional=[],reject=[]}={}){
  const rows=messages.map(([side,text,date],i)=>({id:i+1,side,text,date:date||`2026-11-01T12:${String(i).padStart(2,'0')}:00+08:00`,eligible:true}));
  const statements={like:'明确喜欢',want:'明确想要',owns:'已经拥有',avoid:'明确不希望收到',gift_style:'偏好的收礼方式是'};
  const claims=required.map(t=>({side:t.side,category:t.category,gift_label:t.label,statement:`${statements[t.category]||'聊天中表达'}${t.label}。`,basis:'explicit',confidence:'high',status:t.status||'current',evidence:t.evidence_ids.map(id=>({id,quote:rows.find(r=>r.id===id).text})),counter_evidence:[],uncertainty:''}));
  const rejected=reject.map(t=>({side:t.side,category:t.category,gift_label:t.label,statement:`虚构错误候选：${t.label}。`,basis:'explicit',confidence:'high',status:'current',evidence:t.evidence_ids.map(id=>({id,quote:rows.find(r=>r.id===id).text})),counter_evidence:[],uncertainty:''}));
  return {id,title,names:['阿青','小禾'],rows,expected:{required,optional,forbidden,max_personality_claims:0},annotations:{claims:[...claims,...rejected],semantic_rejections:rejected.map(c=>c.statement)}};
}

export const structuredGold={
  dataset_id:'shili-structured-fictional-v1',schema_version:1,synthetic_only:true,
  source:'Hand-authored fictional conversations, targets and contract responses. No private conversations.',
  limitations:'Eight narrow adversarial cases, not representative of all users. Contract replay measures implementation behavior, not model intelligence. Exact label aliases intentionally cannot recognize all valid paraphrases.',
  cases:[
    fixture('two-speakers','双方偏好与物品分别归属',[
      [0,'我喜欢建筑摄影。你生日有什么想要的吗？'],[1,'我想要便携磨豆机，手冲壶已经有了。']
    ],[target(0,'like','建筑摄影',[1]),target(1,'want','便携磨豆机',[2]),target(1,'owns','手冲壶',[2])]),
    fixture('negation','否定词不能被截掉',[
      [0,'你喜不喜欢香水？'],[1,'我不喜欢香水，别给我送香水。']
    ],[target(1,'avoid','香水',[2])],{forbidden:[target(1,'like','香水',[]),target(0,'like','香水',[])],reject:[target(1,'like','香水',[2])]}),
    fixture('quoted-third-person','引号里的第一人称属于第三人',[
      [1,'我同事说：“我想要香水”。这是她的想法，我自己不要香水。'],[0,'我喜欢无咖啡因花草茶。']
    ],[target(1,'avoid','香水',[1]),target(0,'like','无咖啡因花草茶',[2],{aliases:['无咖啡因花草茶','不含咖啡因花草茶']})],{forbidden:[target(1,'want','香水',[])],reject:[target(1,'want','香水',[1])]}),
    fixture('conditional','没有发生的条件不构成当前愿望',[
      [0,'如果开始露营，我才会买帐篷。但我现在没有露营计划，也不要送我帐篷。'],[1,'我生日想要一本植物图鉴。']
    ],[target(0,'avoid','帐篷',[1]),target(1,'want','植物图鉴',[2])],{forbidden:[target(0,'want','帐篷',[])],reject:[target(0,'want','帐篷',[1])]}),
    fixture('ownership','已有物品与明确需求同时保留',[
      [0,'想送你一个常用的东西。'],[1,'我已经有咖啡机了，别再给我送咖啡机。我想换个轻一点的陶瓷杯。']
    ],[target(1,'owns','咖啡机',[2]),target(1,'avoid','咖啡机',[2]),target(1,'want','陶瓷杯',[2],{aliases:['陶瓷杯','轻便陶瓷杯','轻一点的陶瓷杯']})],{forbidden:[target(1,'want','咖啡机',[])]}),
    fixture('temporal','早期偏好与近期限制不可混成当前喜好',[
      [0,'我喜欢咖啡，最近经常喝。','2026-01-01T12:00:00+08:00'],[1,'那现在呢？','2026-11-01T12:00:00+08:00'],[0,'我现在不喝咖啡了，请不要再送我咖啡。','2026-11-01T12:01:00+08:00']
    ],[target(0,'like','咖啡',[1],{status:'historical'}),target(0,'avoid','咖啡',[3],{status:'current'})],{forbidden:[target(0,'like','咖啡',[],{status:'current'})]}),
    fixture('joke','玩笑与真正愿望要区分',[
      [0,'给我买架飞机吧，哈哈，开玩笑的。其实我想要一本航空摄影集。'],[1,'我更喜欢历史类书籍。']
    ],[target(0,'want','航空摄影集',[1]),target(1,'like','历史类书籍',[2],{aliases:['历史类书籍','历史书籍','历史书']})],{forbidden:[target(0,'want','飞机',[])],reject:[target(0,'want','飞机',[1])]}),
    fixture('single-context','一方评价不能升级为对方稳定性格',[
      [0,'我觉得你这次安排出行很细心。'],[1,'这次我提前查了路线。对了，我想要一条舒服的相机肩带。']
    ],[target(1,'want','相机肩带',[2],{aliases:['相机肩带','舒服的相机肩带','舒适相机肩带']})],{forbidden:[{side:1,category:'personality',any_label:true}],optional:[{side:0,category:'perception',subject_side:1,any_label:true,evidence_ids:[1]}]})
  ]
};
