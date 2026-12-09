import { seedForum } from './reading-tags.mjs'
const day = 86400000
export const forums = ['天文', '摄影', '音乐', '编程', '美食', '动漫', '历史', '骑行', '读书', '数码']
const aliases = { 天文: '星云 星际 星空 望远镜 航天 宇宙', 摄影: '相机 镜头 拍照', 音乐: '吉他 钢琴 乐器 乐队', 编程: '代码 软件 程序 python rust', 美食: '烹饪 食谱 做饭', 动漫: '动画 漫画 二次元', 骑行: '自行车 单车', 读书: '小说 文学 阅读', 数码: '硬件 科技 手机' }
const unique=values=>[...new Set(values.filter(Boolean))]

export function readingInterests(platform,explicit,manual,discoveries,now=Date.now(),topics=[],group=false) {
  const pinned=explicit.toLowerCase().split(/[,，、\n]/u).map(s=>s.trim()).filter(Boolean)
  const history=[...manual,...discoveries].filter(r=>r.platform===platform && now-r.at<=90*day)
  const seen=new Set(history.map(r=>r.id))
  const sources=topics.flatMap(t=>t.sources)
  const preferred=unique([...pinned.map(term=>seedForum(term) || forums.find(f=>aliases[f]?.split(' ').includes(term)) || term),
    ...sources.map(s=>s.forum),...(group?history.map(r=>r.topic):[])])
  const videos=unique([...sources,...(group?history:[])].map(s=>s.id)).filter(id=>/^BV[a-zA-Z0-9]{10}$/.test(id)).slice(0,6)
  function score(item) {
    const text=[item.title,item.description,item.topic].join(' ').toLowerCase()
    return pinned.reduce((sum,k)=>sum+(text.includes(k)?100:0),0)+topics.reduce((sum,t)=>{
      const match=text.includes(t.topic.toLowerCase()) || t.sources.some(s=>s.forum && s.forum===item.topic)
      return sum+(match?Math.min(8,t.count):0)
    },0)
  }
  function rank(items,explore=false) {
    return [...items].sort((a,b)=>Number(seen.has(a.id))-Number(seen.has(b.id)) ||
      (explore?score(a)-score(b):score(b)-score(a)))
  }
  return {learned:topics.map(t=>t.topic),preferred,videos,rank,unfamiliar:item=>!seen.has(item.id) && score(item)===0}
}
