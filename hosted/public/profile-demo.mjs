import {profileInput,profileOutput} from './structured-profiles.mjs';

// Fabricated teaching fixture. Never sourced from an uploaded conversation.
export function makeProfileDemo() {
  const names=['林予','周禾'];
  const source=[
    [1,0,'2026-01-10 10:00:00','我每次出游前都会把路线和末班车时间查好。'],
    [2,1,'2026-01-10 10:01:00','我最近很喜欢手冲咖啡。'],
    [3,0,'2026-01-10 10:02:00','我周末喜欢拍建筑，尤其喜欢复古色调。'],
    [4,1,'2026-01-10 10:03:00','我已经买了一台磨豆机。'],
    [5,0,'2026-10-12 18:00:00','这周出游，我也会先查好路线和末班车时间。'],
    [6,1,'2026-10-12 18:01:00','我现在不喝咖啡了，想换成不含咖啡因的花草茶。'],
    [7,0,'2026-10-12 18:02:00','我已经有索尼相机，别再送我相机，太贵了。'],
    [8,0,'2026-10-12 18:03:00','我想换一条舒服的相机肩带。'],
    [9,1,'2026-10-12 18:04:00','我生日想收到一本放我们旅行照片的手工相册。'],
    [10,1,'2026-10-12 18:05:00','不要给我送香水，我不喜欢香水的味道。'],
    [11,1,'2026-10-12 18:06:00','我喜欢私下收到礼物，不用公开庆祝，也不用很贵。'],
    [12,0,'2026-10-12 18:07:00','我觉得你很重视一起经历过的事情。'],
    [13,1,'2026-10-12 18:08:00','我觉得你安排出行很细心。'],
    [14,1,'2026-10-12 18:09:00','我们是一起上课的同学，也经常一起出去玩。'],
  ];
  const rows=source.map(([id,side,date,text])=>({id,side,date,text,eligible:true,session:id<5?1:2}));
  const evidence=(...ids)=>ids.map(id=>({id,quote:rows.find(r=>r.id===id).text}));
  const claim=(side,category,statement,ids,extra={})=>({side,category,statement,basis:'explicit',confidence:'high',status:'current',evidence:evidence(...ids),counter_evidence:[],uncertainty:'',...extra});
  const claims=[
    claim(0,'like','喜欢建筑摄影和复古色调。',[3],{gift_label:'建筑摄影',status:'historical'}),
    claim(0,'want','希望换一条舒服的相机肩带。',[8],{gift_label:'相机肩带'}),
    claim(0,'owns','已经有索尼相机。',[7],{gift_label:'索尼相机'}),
    claim(0,'avoid','明确说不要再送相机，认为价格过高。',[7],{gift_label:'相机'}),
    claim(0,'behavior','两次出游讨论都主动提前核对路线和末班车时间。',[1,5],{basis:'inferred',confidence:'medium',uncertainty:'仅描述这两次出游安排，不能推及所有生活场景。'}),
    claim(0,'personality','在已读的出游情境中倾向提前规划。',[1,5],{basis:'inferred',confidence:'medium',uncertainty:'这是情境倾向，不是人格诊断。'}),
    claim(1,'like','近期想选择不含咖啡因的花草茶。',[6],{gift_label:'无咖啡因花草茶'}),
    claim(1,'want','生日希望收到装有旅行照片的手工相册。',[9],{gift_label:'手工相册'}),
    claim(1,'owns','聊天中提到已经购买磨豆机。',[4],{gift_label:'磨豆机',status:'historical'}),
    claim(1,'avoid','现在不喝咖啡。',[6],{gift_label:'咖啡'}),
    claim(1,'avoid','明确不希望收到香水。',[10],{gift_label:'香水'}),
    claim(1,'gift_style','偏好私下收礼、价格适度，不需要公开庆祝。',[11],{gift_label:'私下送礼'}),
    claim(1,'value','这次生日重视共同旅行的纪念意义。',[9],{basis:'inferred',confidence:'medium',uncertainty:'只适用于这次明确表达的生日愿望。'}),
    claim(1,'change','从年初喜欢手冲咖啡，变为近期不喝咖啡、考虑花草茶。',[2,6],{previous:'年初喜欢手冲咖啡',current:'近期不喝咖啡，考虑无咖啡因花草茶'}),
    claim(0,'perception','林予认为周禾重视共同经历。',[12],{subject_side:1,confidence:'medium',uncertainty:'这是林予的看法。'}),
    claim(1,'perception','周禾认为林予安排出行细心。',[13],{subject_side:0,confidence:'medium',uncertainty:'这是周禾对出行情境的评价。'}),
    claim(1,'relationship','周禾自述双方是同学，也经常一起出游。',[14],{confidence:'medium',uncertainty:'仅限聊天中明确表达的身份与活动，不推断恋爱关系。'}),
  ];
  const input=profileInput({rows,names});
  const verified=profileOutput({claims},input).claims;
  const report={version:'1',engine:'demo',generated_at:new Date().toISOString(),
    profiles:names.map((name,side)=>({side,name,count:rows.filter(r=>r.side===side).length,claims:verified.filter(c=>c.side===side&&!['perception','relationship'].includes(c.category))})),
    relationship:verified.filter(c=>c.category==='relationship'),perceptions:verified.filter(c=>c.category==='perception'),
    coverage:{total:rows.length,eligible:rows.length,selected:rows.length,processed:rows.length,batches:1,total_batches:1,scope:'full',complete:true,synthesis_status:'demo',synthesis_source_count:14,date_start:rows[0].date,date_end:rows.at(-1).date}};
  const standard=new Blob([JSON.stringify({blob_type:'chat',blob_data:{messages:rows.map(r=>({role:r.side?'assistant':'user',alias:names[r.side],content:r.text,created_at:r.date}))}})],{type:'application/json'});
  return {parsed:{rows,names,counts:names.map((_,i)=>rows.filter(r=>r.side===i).length),omitted:0,standard},report};
}
