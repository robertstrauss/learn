import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { schemas, graphSchemas, validate, assertRecord, recordKinds, CAPABILITIES } from './schema.js';
export { schemas, recordKinds, CAPABILITIES };
export const FORMAT_VERSION = 1;
export const DEFAULT_POLICY = Object.freeze({ version: 'evidence-v1', independentTasks: 2, sessions: 2, delayedHours: 24 });
export const stableId = (prefix, value) => `${prefix}_${createHash('sha256').update(value).digest('hex').slice(0, 32)}`;
export const newId = prefix => `${prefix}_${randomUUID()}`;
const now = () => new Date().toISOString();
const clone = value => JSON.parse(JSON.stringify(value));
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
export function resolveConfig({ home = process.env.LEARN_HOME ?? path.join(os.homedir(), '.learn'), learnerId, database } = {}) {
  home = path.resolve(home);
  let file = {};
  try { file = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!file || typeof file !== 'object' || Array.isArray(file)) throw new Error('Invalid learn config');
  for (const key of Object.keys(file)) if (!['version', 'database', 'learnerId', 'policy'].includes(key)) throw new Error(`Unknown configuration field: ${key}`);
  if (file.version !== undefined && file.version !== 1) throw new Error('Unsupported learn configuration version');
  if(file.policy!==undefined && (!file.policy||typeof file.policy!=='object'||Array.isArray(file.policy)))throw new Error('Invalid policy configuration');
  const policy = { ...DEFAULT_POLICY, ...file.policy };
  if (policy.version !== DEFAULT_POLICY.version || Object.keys(policy).some(k => !Object.hasOwn(DEFAULT_POLICY, k))) throw new Error('Unsupported assessment policy');
  for (const key of ['independentTasks', 'sessions']) if (!Number.isSafeInteger(policy[key]) || policy[key] < 2) throw new Error(`${key} must be an integer >= 2`);
  if (!Number.isFinite(policy.delayedHours) || policy.delayedHours <= 0) throw new Error('delayedHours must be positive');
  const learner = learnerId ?? file.learnerId ?? 'default';
  validate({ type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$' }, learner);
  const location = database ?? file.database ?? 'knowledge.sqlite';
  if (typeof location !== 'string' || !location.trim()) throw new Error('Invalid database path');
  return { home, learnerId: learner, database: path.resolve(home, location), policy };
}
/** Short SQLite transactions serialize independent local processes. Never hold one over inference. */
export class KnowledgeStore {
  constructor(options = {}) {
    this.config = resolveConfig(options);
    fs.mkdirSync(path.dirname(this.config.database), { recursive: true, mode: 0o700 });
    const fresh = !fs.existsSync(this.config.database);
    this.db = new DatabaseSync(this.config.database);
    if (fresh) fs.chmodSync(this.config.database, 0o600);
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
    const version = this.db.prepare('PRAGMA user_version').get().user_version;
    if (version > FORMAT_VERSION) { this.db.close(); throw new Error('Knowledge store is newer than this application'); }
    this.db.exec('PRAGMA journal_mode=WAL;');
    this.db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS records(kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)), PRIMARY KEY(kind,id));
      CREATE TABLE IF NOT EXISTS graph_entries(kind TEXT NOT NULL, entry_key TEXT NOT NULL, object_id TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)), PRIMARY KEY(kind,entry_key));
      CREATE INDEX IF NOT EXISTS graph_object ON graph_entries(kind,object_id);
      CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT OR IGNORE INTO metadata VALUES('revision','0');
      INSERT OR IGNORE INTO metadata VALUES('graph_revision','0');
      PRAGMA user_version=1; COMMIT;`);
    this.depth = 0;
  }
  close() { this.db.close(); }
  revision(graph = false) { return Number(this.db.prepare('SELECT value FROM metadata WHERE key=?').get(graph ? 'graph_revision' : 'revision').value); }
  touch(graph = false) {
    this.db.prepare("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='revision'").run();
    if (graph) this.db.prepare("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='graph_revision'").run();
  }
  transaction(fn, expectedGraphRevision) {
    const outer = this.depth === 0;
    const savepoint=`nested_${this.depth}`;
    if (outer) this.db.exec('BEGIN IMMEDIATE'); else this.db.exec(`SAVEPOINT ${savepoint}`);
    this.depth++;
    try {
      if (expectedGraphRevision !== undefined && this.revision(true) !== expectedGraphRevision) throw new Error('Knowledge graph changed during assessment; retry against the current graph');
      const result = fn();
      if (result && typeof result.then === 'function') throw new Error('Knowledge transactions must be synchronous');
      if (outer) this.db.exec('COMMIT'); else this.db.exec(`RELEASE ${savepoint}`);
      return result;
    } catch (error) { if (outer) this.db.exec('ROLLBACK'); else this.db.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`); throw error; }
    finally { this.depth--; }
  }
  get(kind, id) { const row = this.db.prepare('SELECT data FROM records WHERE kind=? AND id=?').get(kind, id); return row ? JSON.parse(row.data) : null; }
  list(kind) {
    if (!Object.hasOwn(schemas,kind)) throw new Error('Unknown record kind');
    return this.db.prepare('SELECT data FROM records WHERE kind=? ORDER BY id').all(kind).map(r => JSON.parse(r.data));
  }
  existsTarget(id) {
    return !!this.get('concept', id) || !!this.get('relationship', id) || !!this.db.prepare("SELECT 1 FROM graph_entries WHERE kind IN ('nodes','chains') AND object_id=? LIMIT 1").get(id);
  }
  require(kind, id) { const r = this.get(kind, id); if (!r) throw new Error(`Unknown ${kind}: ${id}`); return r; }
  validateReferences(kind, r) {
    if (r.learnerId) this.require('learner', r.learnerId);
    if (r.sourceId) this.require('source', r.sourceId);
    for (const id of r.sourceIds ?? []) this.require('source', id);
    for (const id of [r.targetId && kind !== 'correction' ? r.targetId : null, r.from, r.to].filter(Boolean)) if (!this.existsTarget(id)) throw new Error(`Unknown knowledge target: ${id}`);
    for (const id of r.evidenceIds ?? []) {
      const evidence = this.require('evidence', id);
      if (evidence.learnerId !== r.learnerId) throw new Error('Evidence belongs to another learner');
      if (this.isRetracted('evidence', id)) throw new Error('Cannot assess retracted evidence');
    }
    for (const condition of r.conditions ?? []) if (!r.evidenceIds.includes(condition.evidenceId)) throw new Error('Conditions must refer to cited evidence');
    if (new Set((r.conditions ?? []).map(c=>c.evidenceId)).size !== (r.conditions ?? []).length) throw new Error('Duplicate evidence conditions');
    if (r.supersedes) {
      const prior = this.require(kind, r.supersedes);
      if (prior.learnerId !== r.learnerId) throw new Error('Cannot supersede another learner');
      if (prior.id === r.id || this.list(kind).some(x => x.supersedes === prior.id && x.id !== r.id)) throw new Error('Correction conflicts with an existing successor');
      if (kind === 'assessment' && (prior.targetId !== r.targetId || prior.capability !== r.capability)) throw new Error('Assessment correction must preserve target and capability');
      if (kind === 'evidence' && (prior.sourceId !== r.sourceId || prior.eventId !== r.eventId)) throw new Error('Evidence correction must preserve occurrence');
    }
    if (kind === 'correction') this.require(r.targetKind, r.targetId);
    if (kind === 'evidence') {
      const duplicate = this.list('evidence').find(e => e.sourceId === r.sourceId && e.eventId === r.eventId && e.learnerId === r.learnerId && e.id !== r.id);
      if (duplicate && !r.supersedes) throw new Error('Evidence occurrence already captured; use explicit supersedes for a correction');
    }
  }
  put(kind, value) {
    assertRecord(kind, value);
    const r = clone(value);
    return this.transaction(() => {
      const old = this.get(kind, r.id);
      if(kind==='assessment' && !r.policy) r.policy=clone(old?.policy??this.config.policy);
      if (old && canonical(old) === canonical(r)) return old;
      if (old && kind !== 'source') throw new Error('Records are immutable; submit a new ID with supersedes or an explicit correction');
      if (old && ['app','origin','externalId','kind','createdAt'].some(k => old[k] !== r[k])) throw new Error('Source identity is immutable');
      this.validateReferences(kind, r);
      this.db.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data').run(kind, r.id, JSON.stringify(r));
      this.touch(kind === 'source' || kind === 'concept' || kind === 'relationship');
      return r;
    });
  }
  ensureLearner() {
    const id = this.config.learnerId;
    return this.get('learner', id) ?? this.put('learner', { id, name: id, createdAt: now() });
  }
  registerSource({ app, origin, externalId, label, kind = 'session' }) {
    const id = stableId('src', `${app}:${origin}:${externalId}`);
    const prior = this.get('source', id);
    if (prior && prior.label === label && prior.kind === kind) return prior;
    return this.put('source', { id, app, origin, externalId, label, kind, createdAt: prior?.createdAt ?? now(), updatedAt: now() });
  }
  capture(input) {
    return this.transaction(() => {
    this.ensureLearner();
    const learnerId = this.config.learnerId;
    const candidates = this.list('evidence').filter(e => e.sourceId === input.sourceId && e.eventId === input.eventId && e.learnerId === learnerId);
    const prior = candidates.find(e => !candidates.some(next => next.supersedes === e.id));
    const body = { ...input, learnerId };
    if (prior) {
      const { id, createdAt, supersedes, ...old } = prior;
      if (canonical(old) === canonical(body)) return prior;
    }
    return this.put('evidence', { ...body, id: newId('ev'), createdAt: now(), ...(prior ? { supersedes: prior.id } : {}) });
    });
  }
  isRetracted(kind, id) { return this.list('correction').some(c => c.targetKind === kind && c.targetId === id); }
  active(kind, learnerId = this.config.learnerId) {
    const rows = this.list(kind);
    const replaced = new Set(rows.map(r => r.supersedes).filter(Boolean));
    return rows.filter(r => (!r.learnerId || r.learnerId === learnerId) && !replaced.has(r.id) && !this.isRetracted(kind, r.id));
  }
  graphRead(kind) {
    if (!Object.hasOwn(graphSchemas,kind)) throw new Error('Unknown graph ledger');
    return this.db.prepare('SELECT data FROM graph_entries WHERE kind=? ORDER BY rowid').all(kind).map(r => JSON.parse(r.data));
  }
  graphAppend(kind, value) {
    if(!Object.hasOwn(graphSchemas,kind))throw new Error('Unknown graph ledger');
    validate(graphSchemas[kind], value, kind);
    return this.transaction(() => {
      for (const point of value.provenance ?? []) this.require('source', point.chatId);
      if (value.chatId) this.require('source', value.chatId);
      if (kind === 'chains') {
        if (value.premises.includes(value.conclusion)) throw new Error('An argument cannot conclude its own premise');
        for (const id of [...value.premises, value.conclusion]) if (!this.db.prepare("SELECT 1 FROM graph_entries WHERE kind='nodes' AND object_id=?").get(id)) throw new Error(`Unknown proposition: ${id}`);
        const prior = this.graphRead('chains').find(c => c.id === value.id);
        if (prior && canonical([...prior.premises].sort()) + prior.conclusion !== canonical([...value.premises].sort()) + value.conclusion) throw new Error('Chain identity cannot change');
      }
      const key = stableId('entry', canonical(value));
      const result = this.db.prepare('INSERT OR IGNORE INTO graph_entries VALUES(?,?,?,?)').run(kind, key, value.id ?? value.chatId, JSON.stringify(value));
      if (result.changes) this.touch(true);
    });
  }
  graphReplace(next, expectedRevision) {
    return this.transaction(() => {
      for (const [kind, rows] of Object.entries(next)) {
        if (!Object.hasOwn(graphSchemas,kind) || !Array.isArray(rows)) throw new Error('Invalid replacement ledger');
        rows.forEach(row => validate(graphSchemas[kind], row, kind));
        this.db.prepare('DELETE FROM graph_entries WHERE kind=?').run(kind);
        for (const row of rows) this.graphAppend(kind, row);
      }
      const nodes = new Set(this.graphRead('nodes').map(n => n.id));
      if (this.graphRead('chains').some(c => [...c.premises,c.conclusion].some(id => !nodes.has(id)))) throw new Error('Replacement leaves dangling chains');
      this.touch(true);
    }, expectedRevision);
  }
  assess(targetId, capability, learnerId = this.config.learnerId) {
    if (!CAPABILITIES.includes(capability)) throw new Error('Unknown capability');
    if (!this.existsTarget(targetId)) throw new Error('Unknown knowledge target');
    const policy = this.config.policy;
    const evidence = new Map(this.active('evidence', learnerId).map(e => [e.id,e]));
    const assessments = this.active('assessment', learnerId).filter(a => a.targetId === targetId && a.capability === capability);
    const observations = [];
    for (const a of assessments) for (const id of a.evidenceIds) {
      const original = evidence.get(id);
      if (!original) continue;
      const condition = a.conditions?.find(c=>c.evidenceId===id);
      const e = {...original,...(condition?{assistance:condition.assistance,assessmentContext:condition.assessmentContext,taskId:condition.taskId}:{})};
      if (!e || !['answer','work','learner_text','outcome'].includes(e.kind) || !e.taskId || !e.sessionId) continue;
      observations.push({ a, e });
    }
    // Multiple graders or repeated ingestion of one task cannot multiply evidence.
    const tasks = new Map();
    for (const item of observations.sort((a,b) => Date.parse(a.e.observedAt ?? a.a.createdAt) - Date.parse(b.e.observedAt ?? b.a.createdAt) || a.a.createdAt.localeCompare(b.a.createdAt))) {
      const key = item.e.taskId;
      const old = tasks.get(key);
      // Contradictory supported graders for the same occurrence require review.
      const conflict = old?.conflict || !!(old && old.e.id === item.e.id && old.a.outcome !== item.a.outcome && old.a.certainty === 'supported' && item.a.certainty === 'supported');
      tasks.set(key, { ...item, conflict });
    }
    const rows = [...tasks.values()];
    const successes = rows.filter(({a,e,conflict}) => !conflict && a.certainty === 'supported' && a.outcome === 'correct' && e.assistance === 'none');
    const sessions = new Set(successes.map(x => x.e.sessionId));
    const proficient = successes.length >= policy.independentTasks && sessions.size >= policy.sessions;
    const latestSuccess = Math.max(-Infinity, ...successes.filter(x=>x.e.observedAt).map(x => Date.parse(x.e.observedAt)));
    const needsReview = rows.some(x => x.conflict || (x.a.certainty === 'supported' && ['incorrect','partial'].includes(x.a.outcome) && Date.parse(x.e.observedAt ?? x.a.createdAt) >= latestSuccess));
    const delayedVerified = successes.some(later => successes.some(earlier => earlier.e.observedAt && later.e.observedAt && earlier.e.sessionId !== later.e.sessionId && Date.parse(later.e.observedAt) - Date.parse(earlier.e.observedAt) >= policy.delayedHours * 3600000));
    return { learnerId, targetId, capability, state: proficient ? 'proficient' : observations.some(x=>x.a.outcome!=='unscored') ? 'developing' : 'unassessed', needsReview, delayedVerified,
      transferEvidence: successes.some(x => x.e.assessmentContext === 'novel'), independentTasks: successes.length, sessions: sessions.size,
      lastVerifiedAt: Number.isFinite(latestSuccess) ? new Date(latestSuccess).toISOString() : null,
      evidenceIds: [...new Set(observations.map(x => x.e.id))].sort(), assessmentIds: assessments.map(a => a.id).sort(), policy: clone(policy) };
  }
  summary({ learnerId = this.config.learnerId, targetId } = {}) {
    const assessments = this.active('assessment', learnerId);
    const activeEvidence = new Set(this.active('evidence', learnerId).map(e=>e.id));
    const targets = [...new Set(assessments.map(a => a.targetId))].filter(id => (!targetId || id === targetId) && this.existsTarget(id));
    return { learnerId, capabilities: targets.flatMap(id => CAPABILITIES.map(c => this.assess(id,c,learnerId))), mentalLinks: this.active('mental_link', learnerId).filter(r => r.evidenceIds.every(id=>activeEvidence.has(id)) && (!targetId || r.from === targetId || r.to === targetId) && this.existsTarget(r.from) && this.existsTarget(r.to)), preferences: this.active('preference', learnerId), policy: this.config.policy };
  }
  export({ knowledgeOnly = false } = {}) {
    return this.transaction(() => ({ format: 'learn-knowledge', version: FORMAT_VERSION, records: Object.fromEntries(recordKinds.map(kind => [kind, knowledgeOnly && !['source','concept','relationship'].includes(kind) ? [] : this.list(kind)])), graph: Object.fromEntries(Object.keys(graphSchemas).map(kind => [kind, this.graphRead(kind)])) }));
  }
  import(bundle, { apply = false, expectedRevision, replaceGraph = false } = {}) {
    if (bundle?.format !== 'learn-knowledge' || bundle.version !== FORMAT_VERSION || !bundle.records || !bundle.graph) throw new Error('Unsupported knowledge export');
    if (Object.keys(bundle.records).some(k => !Object.hasOwn(schemas,k)) || Object.keys(bundle.graph).some(k => !Object.hasOwn(graphSchemas,k))) throw new Error('Unknown export section');
    const changes = [];
    let graphChanges, previewRevision;
    // A dry run executes all constraints in a rollback-only transaction, never partial imports.
    const rollback = new Error('validated preview');
    try {
      this.transaction(() => {
        if (expectedRevision !== undefined && this.revision() !== expectedRevision) throw new Error('Store changed since preview');
        previewRevision=this.revision();
        graphChanges = Object.fromEntries(Object.keys(graphSchemas).map(kind=>{
      const before=new Map(this.graphRead(kind).map(row=>[canonical(row),row.id??row.chatId]));
      const after=new Map((bundle.graph[kind]??[]).map(row=>[canonical(row),row.id??row.chatId]));
      return [kind,{added:[...after].filter(([key])=>!before.has(key)).map(([,id])=>id),removed:replaceGraph?[...before].filter(([key])=>!after.has(key)).map(([,id])=>id):[]}];
    }));
        for (const kind of ['source','learner','concept']) for (const row of bundle.records[kind] ?? []) { if (canonical(this.get(kind,row.id)) !== canonical(row)) changes.push({kind,id:row.id}); this.put(kind,row); }
        if (replaceGraph) {
          for (const kind of Object.keys(graphSchemas)) if (!Array.isArray(bundle.graph[kind])) throw new Error('Replacing the graph requires every ledger');
          this.graphReplace(bundle.graph);
        } else for (const kind of ['nodes','chains','coverage','checkpoints']) for (const row of bundle.graph[kind] ?? []) this.graphAppend(kind,row);
        for (const kind of ['relationship','evidence','assessment','mental_link','preference','correction']) {
          let pending = [...(bundle.records[kind] ?? [])];
          while (pending.length) {
            const ready = pending.filter(r => !r.supersedes || this.get(kind,r.supersedes));
            if (!ready.length) throw new Error('Unresolvable correction references');
            for (const row of ready) { if (canonical(this.get(kind,row.id)) !== canonical(row)) changes.push({kind,id:row.id}); this.put(kind,row); }
            pending = pending.filter(r => !ready.includes(r));
          }
        }
        if (!apply) throw rollback;
      });
    } catch (error) { if (error !== rollback) throw error; }
    return { apply, revision: apply ? this.revision() : previewRevision, changes, graphChanges, graphEntries: Object.values(bundle.graph).reduce((n, rows) => n + rows.length, 0) };
  }
}
export { knowledgeTools, KNOWLEDGE_INSTRUCTIONS } from './tools.js';
export { capturePiBranch } from './pi-capture.js';
