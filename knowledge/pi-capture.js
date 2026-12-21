import { stableId } from './index.js';
/** Project persisted Pi branch entries only; never hidden model thinking or arbitrary tool output. */
export function capturePiBranch(store, source, entries) {
  return store.transaction(() => {
    const root=entries.find(entry=>entry.type==='message')?.id??source.id;
    const sessionId=stableId('session',`pi:${root}`);
    const calls=new Map();let captured=0;
    for(const entry of entries) {
      if(entry.type!=='message' || !entry.id) continue;
      const m=entry.message;
      const common={sourceId:source.id,sessionId,assistance:'unknown',assessmentContext:'unknown',outcome:'unscored',...(Number.isFinite(m.timestamp)?{observedAt:new Date(m.timestamp).toISOString()}: {})};
      if(m.role==='user' || m.role==='assistant') {
        const blocks=typeof m.content==='string'?[{type:'text',text:m.content}]:m.content??[];
        for(const [part,b] of blocks.entries()) {
          if(b.type==='toolCall' && ['quiz','ask_user_question'].includes(b.name)) {
            calls.set(b.id,{entry:entry.id,part,question:b.arguments?.question,name:b.name});continue;
          }
          if(b.type!=='text')continue;
          const text=b.text.replace(/<skill\b[^>]*>[\s\S]*?<\/skill>/g,'').trim();
          if(!text)continue;
          // Keep the complete passage in bounded, individually anchored chunks.
          for(let offset=0;offset<text.length;offset+=30000) {
            store.capture({...common,eventId:`${entry.id}:${part}:${offset}`,kind:m.role==='user'?'learner_text':'tutor_text',text:text.slice(offset,offset+30000),taskId:stableId('task',`${sessionId}:${entry.id}`)});captured++;
          }
        }
      } else if(m.role==='toolResult' && ['quiz','ask_user_question'].includes(m.toolName) && !m.isError) {
        const call=calls.get(m.toolCallId),d=m.details;
        if(!call || !d || d.status!=='answered')continue;
        const question=d.question??call.question??'';
        const selections=(d.answers??[]).map(a=>a.label).filter(Boolean);
        const text=[...selections,d.note,...(d.dontKnow?["I don't know"]:[])].filter(Boolean).join('\n');
        if(!text)continue;
        store.capture({...common,eventId:`${entry.id}:answer`,taskId:stableId('task',`${sessionId}:${call.entry}:${call.part}`),kind:'answer',text:text.slice(0,32000),context:[question].filter(Boolean),outcome:d.dontKnow?'dont_know':typeof d.correct==='boolean'?(d.correct?'correct':'incorrect'):'unscored'});captured++;
      }
    }
    return captured;
  });
}
