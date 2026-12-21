import { schemas } from './schema.js';
import { newId } from './index.js';
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const text = { type: 'string', minLength: 1 };
/** Provider-neutral definitions; adapters translate execute results to their tool protocol. */
export function knowledgeTools(store, { source, assessor }) {
  const learner = store.ensureLearner();
  const result = value => {
    const text=JSON.stringify(value);
    if(text.length>64000)throw new Error('Memory result exceeds 64,000 characters. Use a more specific query or smaller limit.');
    return {content:[{type:'text',text}],details:{}};
  };
  const scoped = r => {
    for (const id of r.evidenceIds ?? []) {
      const evidence = store.require('evidence', id);
      if (evidence.sourceId !== source.id || evidence.learnerId !== learner.id) throw new Error('Write assessments only for evidence captured in this session');
    }
  };
  const tool = (name, description, parameters, run) => ({ name, label: name, description, parameters,
    async execute(_id, args) { return result(run(args)); } });
  const definitions = [
    tool('knowledge_read', 'Read shared subject knowledge and evidence-backed learner state. Graph presence means coverage, never mastery. Search names/statements; use returned stable IDs.', object({ query: {type:'string'}, limit: {type:'integer',minimum:1,maximum:100} }, []), ({ query = '', limit = 30 }) => {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || typeof query !== 'string') throw new Error('Invalid search');
      const q = query.toLowerCase();
      const nodes = store.graphRead('nodes').filter(n => `${n.id} ${n.name} ${n.statement} ${n.aliases.join(" ")}`.toLowerCase().includes(q));
      const selected = [...new Map(nodes.map(n => [n.id,n])).values()].slice(0,limit);
      const ids = new Set(selected.map(n => n.id));
      const concepts = store.list('concept').filter(n => `${n.id} ${n.name} ${n.description}`.toLowerCase().includes(q)).slice(0,limit);
      concepts.forEach(c => ids.add(c.id));
      const full = store.summary();
      return { propositions: selected, concepts, chains: store.graphRead('chains').filter(c => ids.has(c.conclusion)).slice(0,limit), relationships:store.list('relationship').filter(r => ids.has(r.from) || ids.has(r.to)).slice(0,limit), learner: { ...full, capabilities:full.capabilities.filter(c => ids.has(c.targetId)).slice(0,limit*4), mentalLinks:full.mentalLinks.filter(l => ids.has(l.from) || ids.has(l.to)).slice(0,limit) }, truncated: nodes.length > limit };
    }),
    tool('learning_evidence', 'Read this session’s captured learner answers and reasoning, with stable evidence IDs. Evidence is observed text, not automatically graded understanding.', object({ limit: {type:'integer',minimum:1,maximum:100} }, []), ({limit=30}) => {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid limit');
      const rows=store.active('evidence').filter(e=>e.sourceId===source.id);
      return { evidence:rows.slice(-limit),truncated:rows.length>limit };
    }),
    tool('record_knowledge', 'Record a proposition or a jointly-entailing argument explicitly taught in this session. Reuse existing IDs after knowledge_read. This does not assess learner proficiency.', object({ kind:{type:'string',enum:['proposition','chain']}, name:text, statement:text, premises:{type:'array',items:text}, conclusion:text }, ['kind']), args => {
      const createdAt=new Date().toISOString();
      if(args.kind==='proposition') {
        const node={id:newId('n'),name:args.name,statement:args.statement,aliases:[],createdAt,provenance:[{chatId:source.id,messageId:''}]};
        store.graphAppend('nodes',node);return node;
      }
      if(args.kind!=='chain') throw new Error('Unknown knowledge kind');
      const chain={id:newId('arg'),premises:args.premises,conclusion:args.conclusion,createdAt,provenance:[{chatId:source.id,messageId:''}]};
      store.graphAppend('chains',chain);return chain;
    }),
  ];
  for (const kind of ['assessment','mental_link']) {
    const properties={...schemas[kind].properties};
    for(const key of ['id','createdAt','learnerId','assessor']) delete properties[key];
    if(kind==='assessment') { delete properties.method; delete properties.policy; }
    const required=schemas[kind].required.filter(k=>Object.hasOwn(properties,k));
    definitions.push(tool(kind==='assessment'?'record_learning_assessment':'record_mental_link',
      'Attach an attributed interpretation to this session’s actual learner evidence. Distinguish observation from inference. Mark uncertain grading tentative. Independent tasks must be substantively different, not repeated wording. Do not claim no assistance or novel transfer without evidence. Use supersedes to correct an earlier record.', object(properties,required), args => store.transaction(()=>{
        scoped(args);
        return store.put(kind,{...args,id:newId(kind==='assessment'?'as':'ml'),createdAt:new Date().toISOString(),learnerId:learner.id,assessor,...(kind==='assessment'?{method:'model'}:{})});
      })));
  }
  return definitions;
}
export const KNOWLEDGE_INSTRUCTIONS = `Shared learning memory is available through knowledge_read and learning_evidence. Consult relevant prior evidence before probing or planning; graph coverage is not proficiency. Capture subject reasoning with record_knowledge when it is not already present. Use record_learning_assessment for actual learner recall, explanation, application, or transfer; use record_mental_link for demonstrated connections or confusions. Ground every interpretation in captured learner evidence, and distinguish tentative inference from supported assessment. Tutor explanations are not evidence of learner understanding. A task means an independent problem, not a retry; reuse its task ID for retries. Mark assistance and novelty only when observed, otherwise unknown. Correct errors explicitly with supersedes. Proficiency is a configurable evidence rule, not a probability or permanent mastery. needsReview and untested capabilities should guide targeted checks, not arbitrary remedial drilling. Do not infer all prerequisites mastered from a successful advanced answer.`;
