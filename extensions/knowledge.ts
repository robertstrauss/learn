import type { ExtensionAPI, ExtensionContext } from '@mariozechner/pi-coding-agent';
import { KnowledgeStore, knowledgeTools, KNOWLEDGE_INSTRUCTIONS } from '../knowledge/index.js';
import { capturePiBranch } from '../knowledge/pi-capture.js';

/** Install in a teaching project. No provider calls or background scoring jobs. */
export default function knowledge(pi: ExtensionAPI) {
  let store: KnowledgeStore | undefined;
  let enabled = true;
  const memory = (ctx: ExtensionContext) => {
    if (!enabled) throw new Error('Learning memory is paused; use /learn-memory on');
    store ??= new KnowledgeStore();
    const session = ctx.sessionManager.getSessionId();
    const source = store.registerSource({app:'learn',origin:'pi',externalId:session,label:ctx.sessionManager.getSessionName() ?? `Learning session ${session}`});
    capturePiBranch(store,source,ctx.sessionManager.getBranch());
    return {store,source};
  };
  // Registration is lazy: importing this extension does not create a database.
  const names=['knowledge_read','learning_evidence','record_knowledge','record_learning_assessment','record_mental_link'];
  // Read definitions against a non-writing registration stub; executions always resolve the active session.
  const definitions=knowledgeTools({ensureLearner:()=>({id:'default'})} as KnowledgeStore,{source:{id:'registration'} as any,assessor:'registration'});
  for(const definition of definitions) pi.registerTool({...definition,async execute(id,args,_signal,_update,ctx) {
    const {store,source}=memory(ctx);
    const tool=knowledgeTools(store,{source,assessor:`${ctx.model?.provider ?? 'unknown'}:${ctx.model?.id ?? 'unknown'}`}).find(t=>t.name===definition.name)!;
    return tool.execute(id,args);
  }});
  const sync=(_event: unknown,ctx: ExtensionContext)=>{
    if(!enabled)return;
    try{memory(ctx);}catch(error){ctx.ui.notify(`Learning memory: ${error instanceof Error?error.message:String(error)}`,'error');}
  };
  const restore=(_event:unknown,ctx:ExtensionContext)=>{
    enabled=true;
    for(const entry of ctx.sessionManager.getBranch()) if(entry.type==='custom' && entry.customType==='learn-memory') enabled=(entry.data as {enabled:boolean}).enabled;
    const active=pi.getActiveTools().filter(name=>!names.includes(name));
    pi.setActiveTools(enabled?[...active,...names]:active);
    sync(_event,ctx);
  };
  pi.on('session_start',restore);
  pi.on('session_switch',restore);
  pi.on('session_tree',restore);
  pi.on('session_fork',restore);
  pi.on('agent_end',sync);
  pi.on('before_agent_start',(event,ctx)=>{
    if(!enabled)return;
    sync(event,ctx);
    return {systemPrompt:`${event.systemPrompt}\n\n${KNOWLEDGE_INSTRUCTIONS}`};
  });
  pi.on('session_shutdown',()=>{store?.close();store=undefined;});
  pi.registerCommand('learn-memory',{description:'Shared learning memory: on, off, status',handler:async(args,ctx)=>{
    const command=args.trim();
    if(command==='on'||command==='off'){
      enabled=command==='on';pi.appendEntry('learn-memory',{enabled});
      const active=pi.getActiveTools().filter(name=>!names.includes(name));
      pi.setActiveTools(enabled?[...active,...names]:active);
    }
    ctx.ui.notify(enabled?`Shared learning memory: ${memory(ctx).store.config.database}`:'Learning memory paused','info');
  }});
}
