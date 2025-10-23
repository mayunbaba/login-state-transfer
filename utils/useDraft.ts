import { watch } from 'vue'

type RefMap = Record<string, any>

export function useDraft(key: string, mapping: RefMap, options?: { debounce?: number }) {
  const DRAFT_KEY = `draft:${key}`
  const debounce = options?.debounce ?? 200

  let timer: ReturnType<typeof setTimeout> | null = null
  let stopWatch: (() => void) | null = null

  function save() {
    try {
      const snapshot: Record<string, any> = {}
      for (const k of Object.keys(mapping)) {
        try {
          snapshot[k] = mapping[k].value
        } catch (e) {
          // ignore non-ref
          snapshot[k] = mapping[k]
        }
      }
      localStorage.setItem(DRAFT_KEY, JSON.stringify(snapshot))
    } catch (e) {
      console.warn('useDraft save failed', e)
    }
  }

  function scheduleSave() {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      save()
    }, debounce)
  }

  function load() {
    try {
      const raw = localStorage.getItem(DRAFT_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return
      for (const k of Object.keys(parsed)) {
        if (mapping[k]) {
          try {
            mapping[k].value = parsed[k]
          } catch (e) {
            // if mapping not ref, skip
          }
        }
      }
    } catch (e) {
      console.warn('useDraft load failed', e)
    }
  }

  function flush() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    save()
  }

  function start() {
    // create a watch over all mapped refs
    try {
      const sources = Object.values(mapping)
      stopWatch = watch(sources as any, () => {
        scheduleSave()
      }, { deep: true })

      // ensure flush on pagehide/unload
      const onFlush = () => flush()
      window.addEventListener('beforeunload', onFlush)
      window.addEventListener('pagehide', onFlush)
      window.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') onFlush()
      })

      // store cleanup function
      ;(start as any)._cleanup = () => {
        try {
          window.removeEventListener('beforeunload', onFlush)
          window.removeEventListener('pagehide', onFlush)
          window.removeEventListener('visibilitychange', () => {})
        } catch (e) {}
      }
    } catch (e) {
      console.warn('useDraft start failed', e)
    }
  }

  function stop() {
    try {
      if (stopWatch) stopWatch()
      if ((start as any)._cleanup) (start as any)._cleanup()
      flush()
    } catch (e) {
      console.warn('useDraft stop failed', e)
    }
  }

  // auto-start
  start()

  return { load, flush, stop }
}
