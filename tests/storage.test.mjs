import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { transpileModule, ModuleKind } from 'typescript'

const source = await readFile(new URL('../src/storage.ts', import.meta.url), 'utf8')
const { outputText } = transpileModule(source, { compilerOptions: { module: ModuleKind.ESNext } })
const { storage } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)

class LimitedStorage {
  entries = new Map()
  limit = Infinity
  get length() { return this.entries.size }
  key(index) { return [...this.entries.keys()][index] ?? null }
  getItem(key) { return this.entries.get(key) ?? null }
  removeItem(key) { this.entries.delete(key) }
  setItem(key, value) {
    const next = new Map(this.entries).set(key, value)
    const size = [...next].reduce((sum, [k, v]) => sum + k.length + v.length, 0)
    if (size > this.limit) throw new DOMException('Storage full', 'QuotaExceededError')
    this.entries = next
  }
}

const project = { owner: 'author', repo: 'book', fullName: 'author/book', title: 'Book', defaultBranch: 'main' }
const cache = (name, size, updatedAt = 1) => ({
  project: { ...project, fullName: name },
  chapters: [{ path: 'chapter.txt', name: 'chapter.txt', title: 'Chapter', sha: 'sha', content: 'я'.repeat(size) }],
  editedChapters: [], updatedAt,
})
const draft = (dirty, size = 10) => ({ content: 'x'.repeat(size), baseSha: 'sha', dirty, updatedAt: 1 })

function reset() {
  globalThis.localStorage = new LimitedStorage()
  return globalThis.localStorage
}

test('ordinary book caches and drafts round-trip', () => {
  reset()
  const book = cache(project.fullName, 100)
  storage.setBookCache(book)
  storage.setDraft(project.fullName, 'chapter.txt', draft(true))
  assert.deepEqual(storage.getBookCache(project.fullName), book)
  assert.deepEqual(storage.getDraft(project.fullName, 'chapter.txt'), draft(true))
})

test('evicts the oldest cache first and retries the write', () => {
  const local = reset()
  storage.setBookCache(cache('author/old', 100, 1))
  storage.setBookCache(cache('author/recent', 100, 2))
  local.limit = [...local.entries].reduce((sum, [k, v]) => sum + k.length + v.length, 0) + 10
  storage.setBookCache(cache('author/new', 100, 3))
  assert.equal(storage.getBookCache('author/old'), null)
  assert.ok(storage.getBookCache('author/recent'))
  assert.ok(storage.getBookCache('author/new'))
})

test('an oversized book and clean chapter copies do not block opening a book', () => {
  const local = reset()
  storage.setToken('secret')
  storage.setDraft(project.fullName, 'unsent.txt', draft(true))
  local.setItem('another-app', 'keep')
  local.setItem('happy-writer:draft:damaged', '{unreadable')
  const protectedEntries = new Map(local.entries)
  local.limit = 500
  assert.doesNotThrow(() => storage.setBookCache(cache(project.fullName, 5000)))
  assert.doesNotThrow(() => storage.setDraft(project.fullName, 'chapter.txt', draft(false, 5000)))
  assert.equal(storage.getBookCache(project.fullName), null)
  assert.deepEqual(local.entries, protectedEntries)
})

test('dirty drafts reclaim disposable data and survive reloads', () => {
  const local = reset()
  storage.setBookCache(cache(project.fullName, 500))
  storage.setDraft(project.fullName, 'clean.txt', draft(false, 500))
  local.limit = 400
  storage.setDraft(project.fullName, 'unsent.txt', draft(true, 100))
  assert.deepEqual(storage.getDraft(project.fullName, 'unsent.txt'), draft(true, 100))
  assert.equal(storage.getBookCache(project.fullName), null)
  assert.equal(storage.getDraft(project.fullName, 'clean.txt'), null)
})

test('a required write reports quota failure and preserves the previous dirty draft', () => {
  const local = reset()
  storage.setDraft(project.fullName, 'unsent.txt', draft(true))
  local.limit = 200
  assert.throws(() => storage.setDraft(project.fullName, 'unsent.txt', draft(true, 5000)), { name: 'QuotaExceededError' })
  assert.deepEqual(storage.getDraft(project.fullName, 'unsent.txt'), draft(true))
})

test('small settings writes can recover from storage filled by old caches', () => {
  const local = reset()
  storage.setBookCache(cache(project.fullName, 500))
  local.limit = 400
  storage.setProjects([project.fullName])
  storage.setLastChapter(project.fullName, 'chapter.txt')
  assert.deepEqual(storage.getProjects(), [project.fullName])
  assert.equal(storage.getLastChapter(project.fullName), 'chapter.txt')
})

test('no free space for preferences cannot block activation or rendering', () => {
  const local = reset()
  local.limit = 0
  assert.doesNotThrow(() => storage.setBookCache(cache(project.fullName, 100)))
  assert.doesNotThrow(() => storage.setDraft(project.fullName, 'chapter.txt', draft(false)))
  assert.doesNotThrow(() => storage.setLastChapter(project.fullName, 'chapter.txt'))
  assert.doesNotThrow(() => storage.setTheme('dark'))
  assert.doesNotThrow(() => storage.setAutoSync(true))
  assert.doesNotThrow(() => storage.setPosition(project.fullName, 'chapter.txt', 100))
})
