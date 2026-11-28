import type { Chapter, Project } from './github'

export type Draft = {
  content: string
  baseSha: string
  dirty: boolean
  updatedAt: number
}

export type Theme = 'light' | 'dark'

export type BookCache = {
  project: Project
  chapters: Chapter[]
  editedChapters: Chapter[]
  updatedAt: number
}

const tokenKey = 'happy-writer:github-token'
const projectKey = 'happy-writer:projects'
const themeKey = 'happy-writer:theme'
const autoSyncKey = 'happy-writer:auto-sync'
const draftKey = (project: string, path: string) => `happy-writer:draft:${project}:${path}`
const lastChapterKey = (project: string) => `happy-writer:last-chapter:${project}`
const positionKey = (project: string, path: string) => `happy-writer:position:${project}:${path}`
const bookCacheKey = (project: string) => `happy-writer:book-cache:${project}`

function isQuotaError(error: unknown) {
  return error instanceof DOMException && (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED')
}

// Only data that can be fetched again may be evicted. Never remove dirty
// drafts, credentials, preferences, or another application's storage.
function disposableEntries() {
  const entries: { key: string; updatedAt: number }[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key || (!key.startsWith('happy-writer:book-cache:') && !key.startsWith('happy-writer:draft:'))) continue
    try {
      const value = JSON.parse(localStorage.getItem(key) || 'null')
      if (key.startsWith('happy-writer:book-cache:') || value?.dirty === false) {
        entries.push({ key, updatedAt: Number(value?.updatedAt) || 0 })
      }
    } catch {
      // An unreadable draft might contain unsent text; leave it untouched.
      if (key.startsWith('happy-writer:book-cache:')) entries.push({ key, updatedAt: 0 })
    }
  }
  return entries.sort((a, b) => a.updatedAt - b.updatedAt)
}

function setItem(key: string, value: string, optional = false) {
  try {
    try {
      localStorage.setItem(key, value)
      return
    } catch (error) {
      if (!isQuotaError(error)) throw error
    }
    for (const entry of disposableEntries()) {
      localStorage.removeItem(entry.key)
      try {
        localStorage.setItem(key, value)
        return
      } catch (error) {
        if (!isQuotaError(error)) throw error
      }
    }
    throw new DOMException('Недостаточно места для сохранения локальных изменений.', 'QuotaExceededError')
  } catch (error) {
    // Cache writes must not turn a successful GitHub request into a failure.
    // Required writes still report failure rather than silently losing edits.
    if (!optional) throw error
  }
}

export const storage = {
  getToken: () => localStorage.getItem(tokenKey) || '',
  setToken: (token: string) => setItem(tokenKey, token),
  clearToken: () => localStorage.removeItem(tokenKey),
  getProjects: (): string[] => JSON.parse(localStorage.getItem(projectKey) || '[]'),
  setProjects: (projects: string[]) => setItem(projectKey, JSON.stringify(projects)),
  getTheme: (): Theme => localStorage.getItem(themeKey) === 'dark' ? 'dark' : 'light',
  getBookCache(project: string): BookCache | null {
    const raw = localStorage.getItem(bookCacheKey(project))
    if (!raw) return null
    try { return JSON.parse(raw) as BookCache } catch { return null }
  },
  setBookCache(cache: BookCache) {
    setItem(bookCacheKey(cache.project.fullName), JSON.stringify(cache), true)
  },
  setTheme: (theme: Theme) => setItem(themeKey, theme, true),
  getAutoSync() {
    return localStorage.getItem(autoSyncKey) !== 'false'
  },
  setAutoSync(enabled: boolean) {
    setItem(autoSyncKey, String(enabled), true)
  },
  getLastChapter(project: string) {
    return localStorage.getItem(lastChapterKey(project)) || ''
  },
  setLastChapter(project: string, path: string) {
    if (path) setItem(lastChapterKey(project), path, true)
    else localStorage.removeItem(lastChapterKey(project))
  },
  getPosition(project: string, path: string) {
    const value = Number(localStorage.getItem(positionKey(project, path)) || '0')
    return Number.isFinite(value) && value > 0 ? value : 0
  },
  setPosition(project: string, path: string, position: number) {
    setItem(positionKey(project, path), String(Math.max(0, Math.round(position))), true)
  },
  removePosition(project: string, path: string) {
    localStorage.removeItem(positionKey(project, path))
  },
  movePosition(project: string, oldPath: string, newPath: string) {
    const value = localStorage.getItem(positionKey(project, oldPath))
    if (value !== null) setItem(positionKey(project, newPath), value, true)
    localStorage.removeItem(positionKey(project, oldPath))
  },
  getDraft(project: string, path: string): Draft | null {
    const raw = localStorage.getItem(draftKey(project, path))
    return raw ? JSON.parse(raw) as Draft : null
  },
  setDraft(project: string, path: string, draft: Draft) {
    setItem(draftKey(project, path), JSON.stringify(draft), !draft.dirty)
  },
  removeDraft(project: string, path: string) {
    localStorage.removeItem(draftKey(project, path))
  },
  moveDraft(project: string, oldPath: string, newPath: string, fallback: Draft) {
    const draft = this.getDraft(project, oldPath) || fallback
    this.setDraft(project, newPath, draft)
    this.removeDraft(project, oldPath)
  },
}
