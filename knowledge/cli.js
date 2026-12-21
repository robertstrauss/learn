#!/usr/bin/env node
import fs from 'node:fs';
import { KnowledgeStore, resolveConfig } from './index.js';
const args=process.argv.slice(2), command=args.shift();
const option=name=>{const i=args.indexOf(name);return i<0?undefined:args[i+1];};
try {
  if(command==='init') {
    const config=resolveConfig({home:option('--home')});fs.mkdirSync(config.home,{recursive:true,mode:0o700});
    fs.writeFileSync(`${config.home}/config.json`,JSON.stringify({version:1,database:'knowledge.sqlite',learnerId:config.learnerId,policy:config.policy},null,2)+'\n',{flag:'wx',mode:0o600});
    console.log(config.home);
  } else {
    const store=new KnowledgeStore({home:option('--home')});
    try {
      let result;
      switch(command) {
        case 'status': result={...store.config,revision:store.revision(),graphRevision:store.revision(true)};break;
        case 'export': result=store.export({knowledgeOnly:args.includes('--knowledge-only')});break;
        case 'import': {
          const bundle=JSON.parse(fs.readFileSync(args[0],'utf8'));
          const apply=args.includes('--apply');const revision=option('--revision');
          if(apply && (!revision || !/^\d+$/.test(revision))) throw new Error('Preview first, then apply with --revision NUMBER');
          result=store.import(bundle,{apply,replaceGraph:args.includes('--replace-graph'),expectedRevision:revision===undefined?undefined:Number(revision)});break;
        }
        case 'put': result=store.put(args[0],JSON.parse(fs.readFileSync(args[1],'utf8')));break;
        case 'list': result=store.list(args[0]);break;
        case 'summary': result=store.summary({targetId:args[0]?.startsWith('--')?undefined:args[0]});break;
        default: throw new Error('Usage: learn-knowledge init|status|export [--knowledge-only]|import FILE [--apply --revision N]|put KIND FILE|list KIND|summary [TARGET] [--home PATH]');
      }
      console.log(JSON.stringify(result,null,2));
    } finally {store.close();}
  }
} catch(error) {console.error(error.message);process.exitCode=1;}
