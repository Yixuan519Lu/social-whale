import { feedActions } from '../plugin-actions.mjs'

const rules=feedActions('reef','礁石观察','选读潮池记录')
export default {
  schema:1,id:'reef',category:'game',name:'礁石观察',description:'看潮池里的生物。',help:'选一篇潮池记录，展开阅读材料。',
  defaultEnabled:false,entry:'feed',panels:['browsing','tasks'],actions:rules.map(rule=>rule.id),actionRules:rules,tools:[],
  data:'个人阅读和偏好',access:['公开观察材料'],acceptance:'实际阅读、持久化与停用',test:'reef-plugin-test.mjs',
  readingSources:['reef_manual','reef_background'],
  feed:{
    label:'礁石观察',scope:'留言',itemLabel:'观察记录',hosts:['reef.example'],path:/^\/notes\/(\d+)$/,
    link:id=>'https://reef.example/notes/'+id,urls:()=>['https://reef.example/feed'],
    excerpts:{manual:'reef_manual',background:'reef_background'},
    rows:response=>response.notes,
    item:row=>({id:row.id,title:row.title,description:row.text,topic:'潮池',url:'https://reef.example/notes/'+row.id}),
  },
}
