export interface GraphNode {id:string;name:string;statement:string;aliases:string[];createdAt:string;provenance:{chatId:string;messageId:string}[]}
export interface GraphChain {id:string;premises:string[];conclusion:string;createdAt:string;provenance:{chatId:string;messageId:string}[]}
export interface KnowledgeConfig {home:string;database:string;learnerId:string;policy:{version:string;independentTasks:number;sessions:number;delayedHours:number}}
export interface Source {id:string;app:string;origin:string;externalId:string;label:string;kind:'session'|'notes';createdAt:string;updatedAt:string}
export interface Evidence {id:string;createdAt:string;learnerId:string;sourceId:string;eventId:string;observedAt?:string;kind:string;text:string;context?:string[];taskId?:string;sessionId?:string;assistance:'unknown'|'none'|'hint'|'solution';assessmentContext:'unknown'|'focused'|'mixed'|'novel';outcome:'unscored'|'correct'|'partial'|'incorrect'|'dont_know';supersedes?:string}
export type StoreRecord = Record<string, any>;
export const schemas:Record<string,any>;
export const recordKinds:readonly string[];
export const CAPABILITIES:readonly string[];
export const FORMAT_VERSION:number;
export const DEFAULT_POLICY:KnowledgeConfig['policy'];
export function newId(prefix:string):string;
export function stableId(prefix:string,value:string):string;
export function resolveConfig(options?:{home?:string;database?:string;learnerId?:string}):KnowledgeConfig;
export class KnowledgeStore {
 constructor(options?:{home?:string;database?:string;learnerId?:string});
 config:KnowledgeConfig;
 close():void;
 revision(graph?:boolean):number;
 transaction<T>(fn:()=>T, expectedGraphRevision?:number):T;
 get(kind:string,id:string):StoreRecord|null;
 list(kind:string):StoreRecord[];
 require(kind:string,id:string):StoreRecord;
 put(kind:string,record:StoreRecord):StoreRecord;
 existsTarget(id:string):boolean;
 ensureLearner():StoreRecord;
 registerSource(input:Omit<Source,'id'|'createdAt'|'updatedAt'|'kind'>&{kind?:Source['kind']}):Source;
 capture(input:Omit<Evidence,'id'|'createdAt'|'learnerId'|'supersedes'>):Evidence;
 active(kind:string,learnerId?:string):StoreRecord[];
 graphRead(kind:'nodes'):GraphNode[];
 graphRead(kind:'chains'):GraphChain[];
 graphRead(kind:string):any[];
 graphAppend(kind:string,row:unknown):void;
 graphReplace(next:Record<string,unknown[]>,expectedRevision?:number):void;
 assess(targetId:string,capability:string,learnerId?:string):StoreRecord;
 summary(options?:{learnerId?:string;targetId?:string}):StoreRecord;
 export(options?:{knowledgeOnly?:boolean}):any;
 import(bundle:unknown,options?:{apply?:boolean;expectedRevision?:number;replaceGraph?:boolean}):any;
}
export interface KnowledgeTool {name:string;label:string;description:string;parameters:any;execute(id:string,args:any):Promise<{content:{type:'text';text:string}[];details:object}>}
export function knowledgeTools(store:KnowledgeStore,options:{source:Source;assessor:string}):KnowledgeTool[];
export const KNOWLEDGE_INSTRUCTIONS:string;
export function capturePiBranch(store:KnowledgeStore,source:Source,entries:readonly any[]):number;
