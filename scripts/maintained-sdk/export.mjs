import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import {packPayload,hash} from './maintained/scripts/fork-qualification/qualification-observations.mts'
import {sdkNames} from './maintained/scripts/fork-qualification/qualification-recipe.mts'
import {writeSdkExport} from './maintained/scripts/standalone/export-sdk.ts'
const root='payload'
fs.mkdirSync(root)
const packages=sdkNames.map(name=>{
 const dir=(['@livestore/adapter-node','@livestore/adapter-expo'].includes(name)?'platform':'assembly')+'/packages/'+name
 // Incremental caches belong to the compiler and include machine-local resolution details.
 const cache=dir+'/dist/.tsbuildinfo'
 if(fs.existsSync(cache)){
 fs.mkdirSync('compiler-cache',{recursive:true})
 fs.renameSync(cache,'compiler-cache/'+name.split('/')[1])
 }
 const files=packPayload(dir,'pnpm')
 for(const f of files){
 if(f.path.endsWith('.tsbuildinfo'))throw Error(f.path)
 const path=root+'/packages/'+name+'/'+f.path
 fs.mkdirSync(path.slice(0,path.lastIndexOf('/')),{recursive:true})
 fs.copyFileSync(dir+'/'+f.path,path)
 }
 return {name,sha256:hash(JSON.stringify(files)),files}
})
const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim()
git('init','-q')
git('add','-f','packages')
git('commit','-qm','Isolated stable SDK payload for consumer checks')
const head=git('rev-parse','HEAD')
const directoryIdentity=hash(JSON.stringify(packages.map(({name,sha256})=>({name,sha256}))))
const inputs=['revision','assembly/pnpm-lock.yaml','platform/pnpm-lock.yaml','export.mjs']
const sourceSeal=hash(JSON.stringify([directoryIdentity,...inputs.map(p=>[p,hash(fs.readFileSync(p))])]))
const files=packages.reduce((s,p)=>s+p.files.length,0)
writeSdkExport({root,head,output:'stable-sdk',inventory:{contract:'livestore-qualified-package-payload-v1',sourceSeal,files,directoryIdentity,packages}})
console.log({head,sourceSeal,files,directoryIdentity})
