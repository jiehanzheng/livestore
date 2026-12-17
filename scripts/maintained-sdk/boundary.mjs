import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {init,parse} from './assembly/node_modules/.pnpm/es-module-lexer@2.1.0/node_modules/es-module-lexer/dist/lexer.js'
await init
const root='stable-sdk/packages/@livestore/'
const seen=new Set(), calls=[]
const privateNames=['bindFreshSource','withRetainedSource','retainedSourceMaintenanceOpener','scanSource','readSourceMetadata','certifyOpfsSourceInventory','consumeOpfsSourceInventory']
const modules=['@livestore/common/source-maintenance/internal','@livestore/sqlite-wasm/browser/internal-source']
function check(file){
 if(seen.has(file))return
 seen.add(file)
 const js=fs.readFileSync(file,'utf8')
 const [imports,exports]=parse(js)
 for(const e of exports)assert(!privateNames.includes(e.n),file+' leaks '+e.n)
 for(const i of imports){
 const statement=js.slice(i.ss,i.se)
 if(!statement.startsWith('export'))continue
 assert(!modules.includes(i.n),statement)
 for(const key of privateNames)assert(!new RegExp('\\b'+key+'\\b').test(statement),statement)
 if(/^export\s*\*/.test(statement)&&i.n?.startsWith('.'))check(path.join(path.dirname(file),i.n))
 }
}
for(const name of fs.readdirSync(root)){
 const base=root+name+'/'
 const pkg=JSON.parse(fs.readFileSync(base+'package.json'))
 for(const [key,val] of Object.entries(pkg.publishConfig?.exports??{})){
 assert(key!=='./source-db/internal')
 if(modules.includes(pkg.name+key.slice(1)))continue
 for(const target of [val].flatMap(v=>typeof v==='string'?[v]:Object.values(v)))
 if(typeof target==='string'&&target.endsWith('.js')&&!target.includes('*'))check(base+target)
 }
 for(const f of fs.readdirSync(base+'src',{recursive:true})){
 if(!/\.[cm]?[jt]sx?$/.test(f)||/\.test\.|__tests__|\.d\.ts$/.test(f))continue
 const s=fs.readFileSync(base+'src/'+f,'utf8')
 assert(!s.includes('@livestore/common/source-db/internal'))
 for(const [idx,m] of modules.entries())if(s.includes(m)){
 const expected=idx?'certifyOpfsSourceInventory':'retainedSourceMaintenanceOpener'
 assert.equal(s.split(m).length,2)
 assert(s.includes("import { "+expected+" } from '"+m+"'"),f)
 calls.push(name+'/'+f)
 }
 }
}
assert.deepEqual(calls.sort(),['adapter-expo/source-maintenance.ts','adapter-node/source-maintenance.ts','adapter-web/web-worker/common/persisted-sqlite.ts','sqlite-wasm/browser/opfs/maintenance.ts'])
console.log(seen.size,'public and re-exported modules checked',calls)
