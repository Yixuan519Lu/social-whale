import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// Exercise production entry points with the candidate present only inside this test directory.
export function stageExample(directory,id='shellprobe') {
  const root=path.resolve(import.meta.dirname,'../..')
  for (const file of ['lib','SOUL.md','package.json','assets/persona-markdown.js']) {
    const dest=path.join(directory,file)
    fs.mkdirSync(path.dirname(dest),{recursive:true})
    fs.cpSync(path.join(root,file),dest,{recursive:true,filter:src=>id!==null || src!==path.join(root,'lib/plugins')})
  }
  if (id) fs.copyFileSync(path.join(root,'tools/fixtures/plugins/'+id+'-example.mjs'),path.join(directory,'lib/plugins/'+id+'.mjs'))
  const file=path.join(directory,'lib/plugin-catalog.mjs')
  const original=fs.readFileSync(file,'utf8')
  const registered=id===null?'export const defaultPlugins=[]\nexport const catalog=[]\n':original.replace('export const catalog = [',"import candidate from './plugins/"+id+".mjs'\nexport const catalog = [candidate,")
  assert.notEqual(registered,original)
  fs.writeFileSync(file,registered)
  return name=>import(pathToFileURL(path.join(directory,'lib',path.extname(name)?name:name+'.mjs')))
}
