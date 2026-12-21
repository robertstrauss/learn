/** Portable schemas: the same contracts validate CLI imports and agent tools. */
const string = { type: 'string', minLength: 1, maxLength: 32000 };
const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$', maxLength: 200 };
const time = { type: 'string', format: 'date-time' };
const strings = { type: 'array', items: string, maxItems: 200 };
const ids = { type: 'array', items: id, minItems: 1, maxItems: 200, uniqueItems: true };
const choice = (...values) => ({ type: 'string', enum: values });
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const base = { id, createdAt: time };
const evidenceRefs = { evidenceIds: ids };
const policy = object({version:choice('evidence-v1'),independentTasks:{type:'integer',minimum:2},sessions:{type:'integer',minimum:2},delayedHours:{type:'number',minimum:0.000001}});
const condition = object({ evidenceId: id, assistance: choice('unknown','none','hint','solution'), assessmentContext: choice('unknown','focused','mixed','novel'), taskId: id });
export const CAPABILITIES = ['recall', 'explain', 'apply', 'transfer'];
export const schemas = {
  source: object({ ...base, app: string, origin: id, externalId: string, label: string, kind: choice('session', 'notes'), updatedAt: time }),
  learner: object({ ...base, name: string }),
  concept: object({ ...base, name: string, description: string, sourceIds: ids }),
  relationship: object({ ...base, from: id, to: id, relation: choice('prerequisite', 'analogy', 'contrasts', 'part_of', 'example_of'), description: string, sourceIds: ids }),
  evidence: object({ ...base, learnerId: id, sourceId: id, eventId: string, observedAt: time, kind: choice('learner_text', 'tutor_text', 'question', 'answer', 'problem', 'work', 'outcome'), text: string, context: strings, taskId: id, sessionId: id, assistance: choice('unknown', 'none', 'hint', 'solution'), assessmentContext: choice('unknown', 'focused', 'mixed', 'novel'), outcome: choice('unscored', 'correct', 'partial', 'incorrect', 'dont_know'), supersedes: id }, ['id', 'createdAt', 'learnerId', 'sourceId', 'eventId', 'kind', 'text', 'assistance', 'assessmentContext', 'outcome']),
  assessment: object({ ...base, learnerId: id, targetId: id, capability: choice(...CAPABILITIES), ...evidenceRefs, policy, conditions: {type:'array',items:condition,maxItems:100}, outcome: choice('correct', 'partial', 'incorrect', 'unscored'), rationale: string, assessor: string, method: choice('human', 'model', 'deterministic'), certainty: choice('tentative', 'supported'), supersedes: id }, ['id', 'createdAt', 'learnerId', 'targetId', 'capability', 'evidenceIds', 'outcome', 'rationale', 'assessor', 'method', 'certainty']),
  mental_link: object({ ...base, learnerId: id, from: id, to: id, relation: choice('connects', 'analogy', 'confuses', 'prerequisite_gap'), description: string, ...evidenceRefs, assessor: string, certainty: choice('tentative', 'supported'), supersedes: id }, ['id', 'createdAt', 'learnerId', 'from', 'to', 'relation', 'description', 'evidenceIds', 'assessor', 'certainty']),
  preference: object({ ...base, learnerId: id, goal: string, preferences: strings, supersedes: id }, ['id', 'createdAt', 'learnerId', 'goal', 'preferences']),
  correction: object({ ...base, targetKind: choice('evidence', 'assessment', 'mental_link', 'preference'), targetId: id, reason: string, author: string }),
};
const point = object({ chatId: id, messageId: { type: 'string', maxLength: 500 } });
export const graphSchemas = {
  nodes: object({ ...base, name: string, statement: string, aliases: strings, provenance: { type: 'array', items: point, minItems: 1, maxItems: 10000 } }),
  chains: object({ ...base, premises: ids, conclusion: id, provenance: { type: 'array', items: point, minItems: 1, maxItems: 10000 } }),
  coverage: object({ chatId: id, fp: string, tokens: { type: 'number', minimum: 0 }, foldedAt: time }),
  checkpoints: object({ chatId: id, foldedAt: time }),
};
export function validate(schema, value, at = 'record') {
  if (!schema) throw new Error(`Unknown schema: ${at}`);
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${at}: expected object`);
    for (const key of schema.required ?? []) if (!(key in value)) throw new Error(`${at}.${key}: required`);
    for (const [key, item] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties,key)) throw new Error(`${at}.${key}: unknown field`);
      validate(schema.properties[key], item, `${at}.${key}`);
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) throw new Error(`${at}: invalid array length`);
    if (schema.uniqueItems && new Set(value.map(v => JSON.stringify(v))).size !== value.length) throw new Error(`${at}: duplicates`);
    value.forEach((item, index) => validate(schema.items, item, `${at}[${index}]`));
  } else if ((schema.type === 'number' || schema.type === 'integer')) {
    if (typeof value !== 'number' || !Number.isFinite(value) || (schema.type==='integer'&&!Number.isSafeInteger(value)) || value < (schema.minimum ?? -Infinity)) throw new Error(`${at}: invalid number`);
  } else if (schema.type === 'string') {
    if (typeof value !== 'string' || value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? Infinity) || (schema.minLength && !value.trim())) throw new Error(`${at}: invalid string`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) throw new Error(`${at}: invalid identifier`);
    if (schema.enum && !schema.enum.includes(value)) throw new Error(`${at}: invalid value`);
    if (schema.format === 'date-time' && (!/^\d{4}-\d\d-\d\dT/.test(value) || !Number.isFinite(Date.parse(value)))) throw new Error(`${at}: invalid timestamp`);
  }
}
export const assertRecord = (kind, record) => {if(!Object.hasOwn(schemas,kind))throw new Error('Unknown record kind');validate(schemas[kind], record, kind);};
export const recordKinds = Object.freeze(Object.keys(schemas));
