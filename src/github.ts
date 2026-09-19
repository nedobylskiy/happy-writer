import { Octokit } from '@octokit/rest'

export type Project = {
  owner: string
  repo: string
  fullName: string
  title: string
  defaultBranch: string
}

export type Chapter = {
  path: string
  name: string
  title: string
  sha: string
  content: string
}

export function createGithub(token: string) {
  return new Octokit({ auth: token })
}

function decodeBase64Utf8(value: string) {
  const bytes = Uint8Array.from(atob(value.replace(/\n/g, '')), (c) => c.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

export function encodeBase64Utf8(value: string) {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let cursor = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor++
      if (index >= items.length) break
      out[index] = await fn(items[index])
    }
  }))
  return out
}

function chapterTitle(name: string) {
  return name.replace(/\.(md|txt)$/i, '').replace(/^\d+[. _-]*/, '')
}

const translit: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
}

function frameworkSlug(value: string) {
  const latin = Array.from(value.toLowerCase()).map((char) => translit[char] ?? char).join('')
  return latin
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-') || 'chapter'
}

export function frameworkChapterName(input: string) {
  const withoutExtension = input.replace(/\.(md|txt)$/i, '').trim()
  const numberMatch = withoutExtension.match(/^0*(\d+)(?:[. _-]+)?(.*)$/)
  const number = numberMatch ? Number(numberMatch[1]) : 1
  const title = (numberMatch?.[2] || withoutExtension).trim() || `chapter-${number}`
  return `${String(number).padStart(2, '0')}-${frameworkSlug(title)}.txt`
}

export async function discoverProjects(octokit: Octokit): Promise<Project[]> {
  const { data: repos } = await octokit.repos.listForAuthenticatedUser({
    per_page: 100,
    sort: 'updated',
    affiliation: 'owner,collaborator,organization_member',
  })

  const found = await mapLimit(repos, 6, async (repo) => {
    try {
      const { data } = await octokit.repos.getContent({ owner: repo.owner.login, repo: repo.name, path: 'book.config.json' })
      if (Array.isArray(data) || data.type !== 'file' || !('content' in data)) return null
      const config = JSON.parse(decodeBase64Utf8(data.content)) as { title?: string }
      return { owner: repo.owner.login, repo: repo.name, fullName: repo.full_name, title: config.title || repo.name, defaultBranch: repo.default_branch } satisfies Project
    } catch { return null }
  })
  return found.filter((project): project is Project => Boolean(project))
}

export async function loadProject(octokit: Octokit, fullName: string): Promise<Project> {
  const [owner, repo] = fullName.split('/')
  if (!owner || !repo) throw new Error('Используй формат owner/repository')
  const [{ data: meta }, { data: configData }] = await Promise.all([
    octokit.repos.get({ owner, repo }),
    octokit.repos.getContent({ owner, repo, path: 'book.config.json' }),
  ])
  if (Array.isArray(configData) || configData.type !== 'file' || !('content' in configData)) throw new Error('book.config.json не найден')
  const config = JSON.parse(decodeBase64Utf8(configData.content)) as { title?: string }
  return { owner, repo, fullName, title: config.title || repo, defaultBranch: meta.default_branch }
}

export async function loadChapter(octokit: Octokit, project: Project, path: string): Promise<Chapter> {
  const { data: file } = await octokit.repos.getContent({ owner: project.owner, repo: project.repo, path })
  if (Array.isArray(file) || file.type !== 'file' || !('content' in file)) throw new Error(`Не удалось прочитать ${path}`)
  const name = path.split('/').pop() || path
  return { path, name, title: chapterTitle(name), sha: file.sha, content: decodeBase64Utf8(file.content) }
}

async function loadChapterDirectory(octokit: Octokit, project: Project, path: string): Promise<Chapter[]> {
  const { data } = await octokit.repos.getContent({ owner: project.owner, repo: project.repo, path })
  if (!Array.isArray(data)) throw new Error(`${path} должен быть папкой`)
  const files = data
    .filter((item) => item.type === 'file' && /\.(md|txt)$/i.test(item.name) && item.name !== 'EDITING_RULES.md')
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
  return mapLimit(files, 6, async (item) => loadChapter(octokit, project, item.path))
}

export async function loadChapters(octokit: Octokit, project: Project): Promise<Chapter[]> {
  return loadChapterDirectory(octokit, project, 'manuscript/chapters')
}

export async function loadEditedChapters(octokit: Octokit, project: Project): Promise<Chapter[]> {
  try {
    return await loadChapterDirectory(octokit, project, 'manuscript/edited')
  } catch (error) {
    const status = (error as { status?: number })?.status
    if (status === 404) return []
    throw error
  }
}

export async function saveChapter(octokit: Octokit, project: Project, chapter: Chapter, content: string) {
  const response = await octokit.repos.createOrUpdateFileContents({ owner: project.owner, repo: project.repo, path: chapter.path, message: `write: update ${chapter.name}`, content: encodeBase64Utf8(content), sha: chapter.sha || undefined })
  return response.data.content?.sha || chapter.sha
}

export function createLocalChapter(name: string, content = ''): Chapter {
  const frameworkName = frameworkChapterName(name)
  return { path: `manuscript/chapters/${frameworkName}`, name: frameworkName, title: chapterTitle(frameworkName), sha: '', content }
}

export async function createChapter(octokit: Octokit, project: Project, name: string, content = ''): Promise<Chapter> {
  const frameworkName = frameworkChapterName(name)
  const path = `manuscript/chapters/${frameworkName}`
  const response = await octokit.repos.createOrUpdateFileContents({ owner: project.owner, repo: project.repo, path, message: `write: add ${frameworkName}`, content: encodeBase64Utf8(content) })
  return { path, name: frameworkName, title: chapterTitle(frameworkName), sha: response.data.content?.sha || '', content }
}

export async function renameChapter(octokit: Octokit, project: Project, chapter: Chapter, newName: string): Promise<Chapter> {
  const path = `manuscript/chapters/${newName}`
  if (path === chapter.path) return chapter
  const created = await octokit.repos.createOrUpdateFileContents({ owner: project.owner, repo: project.repo, path, message: `write: rename ${chapter.name} to ${newName}`, content: encodeBase64Utf8(chapter.content) })
  await octokit.repos.deleteFile({ owner: project.owner, repo: project.repo, path: chapter.path, message: `write: remove old chapter path ${chapter.name}`, sha: chapter.sha })
  return { ...chapter, path, name: newName, title: chapterTitle(newName), sha: created.data.content?.sha || '' }
}

export async function deleteChapter(octokit: Octokit, project: Project, chapter: Chapter) {
  await octokit.repos.deleteFile({ owner: project.owner, repo: project.repo, path: chapter.path, message: `write: delete ${chapter.name}`, sha: chapter.sha })
}
