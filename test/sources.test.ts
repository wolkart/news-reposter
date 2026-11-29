import { fixture, fresh, web } from './harness.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { readTelegram } = await import('../src/sources/telegram.ts')
const { readRss, discoverFeed } = await import('../src/sources/rss.ts')
const { safeFetch } = await import('../src/net.ts')

test('сохранённая страница канала разбирается', async () => {
  fresh()
  web.set('https://t.me/s/example_news_demo', fixture('channel.html'))
  const posts = await readTelegram('example_news_demo')
  assert.equal(posts.length, 4)
  for (const post of posts) {
    assert.match(post.id, /^tg:example_news_demo\/\d+$/)
    assert.ok(post.text && !post.text.includes('<'), post.id)
    assert.match(post.url, /^https:\/\/t\.me\/example_news_demo\/\d+$/)
    assert.ok(!Number.isNaN(post.publishedAt.getTime()), post.id)
  }
  assert.ok(posts.some((post) => post.imageUrl))
  assert.ok(posts.some((post) => post.videoUrl))
})

test('сохранённые RSS и Atom разбираются', async () => {
  fresh()
  for (const name of ['feed.rss.xml', 'feed.atom.xml']) {
    web.set('https://site.example/sample', fixture(name))
    const posts = await readRss('https://site.example/sample')
    assert.equal(posts.length, 3, name)
    for (const post of posts) {
      assert.match(post.id, /^rss:[0-9a-f]{16}$/)
      assert.ok(post.title && post.text && !post.text.includes('</'), name)
      assert.match(post.url, /^https:\/\//)
      assert.ok(!Number.isNaN(post.publishedAt.getTime()), name)
    }
  }
})

test('RDF и media:group', async () => {
  fresh()
  web.set(
    'https://site.example/rdf',
    '<rdf:RDF><channel><title>R</title></channel><item><title>T</title><link>https://site.example/1</link><dc:date>2026-01-02T00:00:00Z</dc:date></item></rdf:RDF>',
  )
  web.set(
    'https://site.example/yt',
    '<feed><title>Y</title><entry><id>1</id><link rel="alternate" href="https://site.example/v"/><media:group><media:description>описание</media:description><media:thumbnail url="https://cdn.example/t.jpg"/></media:group></entry></feed>',
  )
  const [rdf] = await readRss('https://site.example/rdf')
  assert.equal(rdf!.title, 'T')
  assert.equal(rdf!.publishedAt.toISOString(), '2026-01-02T00:00:00.000Z')
  const [video] = await readRss('https://site.example/yt')
  assert.equal(video!.text, 'описание')
  assert.equal(video!.url, 'https://site.example/v')
  assert.equal(video!.imageUrl, 'https://cdn.example/t.jpg')
})

test('лента находится по адресу сайта', async () => {
  fresh()
  web.set('https://site.example', '<head><link rel="alternate" type="application/rss+xml" href="/feed"></head>')
  assert.equal(await discoverFeed('site.example'), 'https://site.example/feed')
})

test('фильтр адресов не пускает во внутреннюю сеть', async () => {
  await assert.rejects(safeFetch('http://169.254.169.254/latest/'), /во внутреннюю сеть/)
  await assert.rejects(safeFetch('http://127.0.0.1:1/'), /во внутреннюю сеть/)
})
