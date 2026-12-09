import assert from 'node:assert/strict'
import { test } from 'node:test'
import { socialHandler } from '../lib/social.mjs'

for (const platform of ['tieba', 'bili']) {
  test(platform + ': browse, summarize, and reject a stale selection', async () => {
    const id = platform === 'tieba' ? '42' : 'BV1234567890'
    const calls = []
    let key
    const handler = socialHandler({
      now:()=>Date.parse('2026-12-04T12:00:00+08:00'),
      resolveKey: async () => key,
      readBody: req => req.body,
      request: async (url, options) => {
        calls.push(url)
        if (url.startsWith('https://api.deepseek.com/')) {
          assert.equal(options.headers.Authorization, 'Bearer test-only')
          assert.match(JSON.parse(options.body).messages[1].content, /简介内容/)
          return Response.json({ choices: [{ message: { content: '测试摘要' } }] })
        }
        assert.equal(options.headers, undefined)
        return Response.json(platform === 'tieba'
          ? { data: { thread_list: [{ tid: id, title: '话题', abstract: [{ text: '简介内容' }] }] } }
          : { code: 0, data: { item: [{ bvid: id, title: '视频', desc: '简介内容' }] } })
      },
    })
    async function run(method, selected, query = '') {
      let status, data
      await handler({ url: '/dsh-whale/social.json?platform=' + platform + query, method, body: JSON.stringify({ id: selected }) }, {
        writeHead(code) { status = code }, end(text) { data = JSON.parse(text) },
      })
      return { status, data }
    }
    assert.equal((await run('GET', null, '&snapshot=1')).data.items, null)
    assert.equal(calls.length, 0)
    const feed = await run('GET')
    assert.ok(feed.data.updatedAt > 0)
    assert.deepEqual((await run('GET', null, '&snapshot=1')).data, feed.data)
    assert.equal(feed.status, 200)
    assert.match(feed.data.items[0].url, platform === 'tieba' ? /^https:\/\/tieba\.baidu\.com\// : /^https:\/\/www\.bilibili\.com\/video\//)
    assert.match((await run('POST', id)).data.summary, /简介摘录/)
    key = 'test-only'
    assert.equal((await run('POST', id)).data.summary, '测试摘要')
    assert.equal((await run('POST', 'missing')).status, 404)
    assert.equal(calls.length, 2)
  })
}
