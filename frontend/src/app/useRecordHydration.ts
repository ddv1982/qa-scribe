import { useCallback, useEffect, useRef, useState } from 'react'
import { listDrafts, listFindings, type Draft, type Finding } from '../tauri'
import { formatError } from '../ui/format'
import type { MainView } from '../ui/types'

type UseRecordHydrationOptions = {
  activeSessionId: string | null
  activeView: MainView
}

export type RecordLoadState = 'idle' | 'loading' | 'ready' | 'error'
export type RecordLoadSuspension = { draftVersion: number; findingVersion: number }

export function useRecordHydration({ activeSessionId, activeView }: UseRecordHydrationOptions) {
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [findings, setFindings] = useState<Finding[]>([])
  const [testwareDraftCount, setTestwareDraftCount] = useState(0)
  const [findingCount, setFindingCount] = useState(0)
  const [draftLoadState, setDraftLoadState] = useState<RecordLoadState>('idle')
  const [findingLoadState, setFindingLoadState] = useState<RecordLoadState>('idle')
  const [draftSourceIds, setDraftSourceIds] = useState<ReadonlySet<string> | null>(null)
  const [findingSourceIds, setFindingSourceIds] = useState<ReadonlySet<string> | null>(null)
  const [draftLoadError, setDraftLoadError] = useState<string | null>(null)
  const [findingLoadError, setFindingLoadError] = useState<string | null>(null)

  const draftsSessionIdRef = useRef<string | null>(null)
  const findingsSessionIdRef = useRef<string | null>(null)
  const draftsRef = useRef<Draft[]>([])
  const findingsRef = useRef<Finding[]>([])
  const savedDraftsRef = useRef<Draft[]>([])
  const savedFindingsRef = useRef<Finding[]>([])
  const dirtyDraftIdsRef = useRef<Set<string>>(new Set())
  const dirtyFindingIdsRef = useRef<Set<string>>(new Set())
  const draftLoadVersionRef = useRef(0)
  const findingLoadVersionRef = useRef(0)
  const activeSessionIdRef = useRef(activeSessionId)

  const adoptPersistedDraftSource = useCallback((draft: Draft) => {
    if (draft.kind !== 'testware' || activeSessionIdRef.current !== draft.sessionId || draftsSessionIdRef.current !== draft.sessionId) return
    setDraftSourceIds(ids => ids && new Set([...ids, draft.id]))
  }, [])

  const adoptPersistedFindingSource = useCallback((finding: Finding) => {
    if (activeSessionIdRef.current !== finding.sessionId || findingsSessionIdRef.current !== finding.sessionId) return
    setFindingSourceIds(ids => ids && new Set([...ids, finding.id]))
  }, [])

  const invalidateDraftLoads = useCallback(() => {
    draftLoadVersionRef.current += 1
    setDraftLoadState((current) => current === 'loading' ? 'ready' : current)
  }, [])

  const invalidateFindingLoads = useCallback(() => {
    findingLoadVersionRef.current += 1
    setFindingLoadState((current) => current === 'loading' ? 'ready' : current)
  }, [])

  const invalidateRecordLoads = useCallback(() => {
    invalidateDraftLoads()
    invalidateFindingLoads()
  }, [invalidateDraftLoads, invalidateFindingLoads])

  const resetRecordHydration = useCallback(() => {
    invalidateRecordLoads()
    draftsSessionIdRef.current = null
    findingsSessionIdRef.current = null
    draftsRef.current = []
    findingsRef.current = []
    savedDraftsRef.current = []
    savedFindingsRef.current = []
    setDraftSourceIds(null); setFindingSourceIds(null)
    setDraftLoadState('idle')
    setFindingLoadState('idle')
    setDraftLoadError(null)
    setFindingLoadError(null)
  }, [invalidateRecordLoads])

  const loadDraftsForSession = useCallback((sessionId: string, options?: LoadOptions) =>
    loadRecords<Draft>(sessionId, options, activeSessionIdRef, {
      list: listDrafts, version: draftLoadVersionRef, session: draftsSessionIdRef, current: draftsRef,
      saved: savedDraftsRef, dirty: dirtyDraftIdsRef, setRecords: setDrafts, setCount: setTestwareDraftCount,
      setState: setDraftLoadState, setError: setDraftLoadError, setSources: setDraftSourceIds,
      include: draft => draft.kind === 'testware',
    }), [])

  const loadFindingsForSession = useCallback((sessionId: string, options?: LoadOptions) =>
    loadRecords<Finding>(sessionId, options, activeSessionIdRef, {
      list: listFindings, version: findingLoadVersionRef, session: findingsSessionIdRef, current: findingsRef,
      saved: savedFindingsRef, dirty: dirtyFindingIdsRef, setRecords: setFindings, setCount: setFindingCount,
      setState: setFindingLoadState, setError: setFindingLoadError, setSources: setFindingSourceIds,
      include: () => true,
    }), [])

  const suspendRecordLoads = useCallback((): RecordLoadSuspension => {
    invalidateRecordLoads()
    return {
      draftVersion: draftLoadVersionRef.current,
      findingVersion: findingLoadVersionRef.current,
    }
  }, [invalidateRecordLoads])

  const restoreRecordLoads = useCallback(async (suspension: RecordLoadSuspension): Promise<void> => {
    if (
      draftLoadVersionRef.current !== suspension.draftVersion
      || findingLoadVersionRef.current !== suspension.findingVersion
      || !activeSessionId
    ) return
    try {
      if (activeView === 'testware') {
        await loadDraftsForSession(activeSessionId, { force: true })
      } else if (activeView === 'findings') {
        await loadFindingsForSession(activeSessionId, { force: true })
      }
    } catch {
      // The loader owns its error state and retry UI.
    }
  }, [activeSessionId, activeView, loadDraftsForSession, loadFindingsForSession])

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId
  }, [activeSessionId])

  useEffect(() => {
    draftsRef.current = drafts
  }, [drafts])

  useEffect(() => {
    findingsRef.current = findings
  }, [findings])

  useEffect(() => {
    if (!activeSessionId || activeView !== 'testware') return
    const timeout = window.setTimeout(() => void loadDraftsForSession(activeSessionId).catch(() => undefined), 0)
    return () => window.clearTimeout(timeout)
  }, [activeSessionId, activeView, loadDraftsForSession])

  useEffect(() => {
    if (!activeSessionId || activeView !== 'findings') return
    const timeout = window.setTimeout(() => void loadFindingsForSession(activeSessionId).catch(() => undefined), 0)
    return () => window.clearTimeout(timeout)
  }, [activeSessionId, activeView, loadFindingsForSession])

  return {
    drafts,
    findings,
    testwareDraftCount,
    findingCount,
    draftLoadError, draftSourceIds, findingSourceIds,
    draftLoadState,
    findingLoadError,
    findingLoadState,
    draftsRef,
    findingsRef,
    savedDraftsRef,
    savedFindingsRef,
    dirtyDraftIdsRef,
    dirtyFindingIdsRef,
    setDrafts,
    setFindings,
    setTestwareDraftCount,
    setFindingCount,
    invalidateDraftLoads,
    invalidateFindingLoads,
    resetRecordHydration,
    suspendRecordLoads,
    restoreRecordLoads,
    loadDraftsForSession,
    loadFindingsForSession,
    adoptPersistedDraftSource,
    adoptPersistedFindingSource,
  }
}

export function mergeRecordLists<T extends { id: string; sessionId: string }>(
  loaded: T[],
  previous: T[],
  sessionId: string,
  options: { dirtyIds?: Set<string>; replace?: boolean } = {},
): T[] {
  const loadedIds = new Set(loaded.map((record) => record.id))
  const dirtyRecords = new Map(
    previous.filter((record) => record.sessionId === sessionId && options.dirtyIds?.has(record.id)).map((record) => [record.id, record]),
  )
  const localOnly = previous.filter(
    (record) => record.sessionId === sessionId && !loadedIds.has(record.id) && (!options.replace || options.dirtyIds?.has(record.id)),
  )
  return [...localOnly, ...loaded.map((record) => dirtyRecords.get(record.id) ?? record)]
}

type LoadOptions = { force?: boolean; replace?: boolean }
type Cell<T> = { current: T }

async function loadRecords<T extends Draft | Finding>(
  sessionId: string, options: LoadOptions = {}, active: Cell<string | null>, store: {
    list: (id: string) => Promise<T[]>; version: Cell<number>; session: Cell<string | null>
    current: Cell<T[]>; saved: Cell<T[]>; dirty: Cell<Set<string>>
    setRecords: (rows: T[]) => void; setCount: (count: number) => void; include: (row: T) => boolean
    setState: (value: RecordLoadState) => void; setError: (message: string | null) => void
    setSources: (ids: Set<string>) => void
  },
) {
  if (!options.force && store.session.current === sessionId) return store.current.current
  store.setState('loading')
  store.setError(null)
  const version = ++store.version.current
  const stale = () => store.version.current !== version || active.current !== sessionId
  let loaded: T[]
  try { loaded = await store.list(sessionId) } catch (cause) {
    if (stale()) return store.current.current
    store.setError(formatError(cause))
    store.setState('error')
    throw cause
  }
  if (stale()) return store.current.current
  store.setSources(new Set(loaded.filter(store.include).map(row => row.id)))
  store.saved.current = loaded
  const next = mergeRecordLists(loaded, store.current.current, sessionId, { dirtyIds: store.dirty.current, replace: options.replace })
  store.session.current = sessionId
  store.current.current = next
  store.setRecords(next)
  store.setCount(next.filter(store.include).length)
  store.setState('ready')
  return next
}
