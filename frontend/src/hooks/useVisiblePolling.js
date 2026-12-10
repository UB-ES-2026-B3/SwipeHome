import { useEffect, useRef } from 'react'

export function useVisiblePolling(callback, interval = 5000) {
  const callbackRef = useRef(callback)

  useEffect(() => {
    callbackRef.current = callback
  }, [callback])

  useEffect(() => {
    const poll = () => {
      if (document.visibilityState === 'visible') callbackRef.current()
    }
    const timer = window.setInterval(poll, interval)
    return () => {
      window.clearInterval(timer)
    }
  }, [interval])
}
