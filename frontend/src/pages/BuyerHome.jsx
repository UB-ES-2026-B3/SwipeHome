import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { decideProperty, exploreProperties, getExplorerProperty, getExplorerListingDetail } from '../api/properties'
import { DashboardHeader } from '../components/DashboardHeader'
import { IconHeart } from '../components/IconHeart'
import { PresentationProfileIdentity } from '../components/PresentationProfileIdentity'
import { PropertyDetails, PropertyGallery } from '../components/PropertyDetails'
import { RefreshButton } from '../components/RefreshButton'
import { SearchPreferencesForm } from '../components/SearchPreferencesForm'
import { useAuth } from '../hooks/useAuth'
import { useVisiblePolling } from '../hooks/useVisiblePolling'

const SWIPE_THRESHOLD = 72
const INTERACTIVE = 'button, a, input, select, textarea'

export function BuyerHome() {
  const { expireSession } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const alertPropertyId = searchParams.get('aviso')
  const navigate = useNavigate()
  const [properties, setProperties] = useState([])
  const [status, setStatus] = useState('loading')
  const [error, setError] = useState('')
  const [decisionError, setDecisionError] = useState('')
  const [retryDecision, setRetryDecision] = useState(null)
  const [decisionBusy, setDecisionBusy] = useState(false)
  const [offset, setOffset] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [preferencesOpen, setPreferencesOpen] = useState(false)
  const pointer = useRef(null)
  const decisionLock = useRef(false)
  const loadingLock = useRef(null)
  const requestVersion = useRef(0)
  const propertyRefreshLock = useRef(false)
  const nextCursor = useRef(null)
  const skippedAlertId = useRef(null)

  const property = properties[0]

  const invalidateRequests = useCallback(() => {
    requestVersion.current++
    loadingLock.current = null
  }, [])

  function openProperty() {
    if (property) navigate(`/inmuebles/${encodeURIComponent(property.id)}`)
  }

  const loadProperties = useCallback(async (reset = false, showLoading = true) => {
    if (loadingLock.current !== null) return
    const request = ++requestVersion.current
    loadingLock.current = request
    if (reset) nextCursor.current = null
    if (showLoading) {
      setStatus('loading')
      setError('')
    }
    try {
      let cursor = reset ? null : nextCursor.current
      let items
      const visitedCursors = new Set()
      do {
        const result = await exploreProperties(cursor)
        if (requestVersion.current !== request) return
        if (!result.ok) {
          if (result.status === 401) {
            await expireSession()
            return
          }
          setError(result.data?.error || 'No se pudieron cargar las viviendas.')
          setStatus('error')
          return
        }
        items = (result.data.items || []).filter((item) => item.id !== skippedAlertId.current)
        cursor = result.data.next_cursor || null
        if (cursor && visitedCursors.has(cursor)) {
          setError('No se pudieron cargar más viviendas. Inténtalo de nuevo.')
          setStatus('error')
          return
        }
        if (cursor) visitedCursors.add(cursor)
      } while (items.length === 0 && cursor)
      setProperties((current) => reset ? items : [...current, ...items])
      nextCursor.current = cursor
      setStatus('ready')
    } catch {
      if (requestVersion.current === request) {
        setError('No hay conexión con el servidor. Inténtalo de nuevo.')
        setStatus('error')
      }
    } finally {
      if (loadingLock.current === request) loadingLock.current = null
    }
  }, [expireSession])

  const loadAlertProperty = useCallback(async (propertyId, signal) => {
    const request = ++requestVersion.current
    setStatus('loading')
    setError('')
    setDecisionError('')
    try {
      const result = await getExplorerProperty(propertyId, signal)
      if (signal?.aborted || requestVersion.current !== request) return
      if (result.status === 401) {
        await expireSession()
      } else if (result.status === 404) {
        setStatus('unavailable')
      } else if (!result.ok || result.data?.id !== propertyId) {
        setError(typeof result.data?.error === 'string' ? result.data.error : 'No se pudo cargar la vivienda.')
        setStatus('error')
      } else {
        setProperties([result.data])
        setStatus('ready')
      }
    } catch {
      if (!signal?.aborted && requestVersion.current === request) {
        setError('No hay conexión con el servidor. Inténtalo de nuevo.')
        setStatus('error')
      }
    }
  }, [expireSession])

  const refreshCurrentProperty = useCallback(async () => {
    if (preferencesOpen || decisionLock.current || propertyRefreshLock.current || status === 'loading') return
    if (alertPropertyId && (status !== 'ready' || !property)) return
    if (status === 'error' || !property) {
      await loadProperties(true, false)
      return
    }

    propertyRefreshLock.current = true
    const request = requestVersion.current
    try {
      const result = await getExplorerListingDetail(property.id)
      if (requestVersion.current !== request) return
      if (result.status === 401) {
        await expireSession()
        return
      }
      if (result.status === 404) {
        if (alertPropertyId) {
          setStatus('unavailable')
          return
        }
        setProperties((current) => current[0]?.id === property.id ? current.slice(1) : current)
        if (properties.length === 1 && nextCursor.current) await loadProperties(false, false)
        return
      }
      if (!result.ok || result.data?.id !== property.id) {
        throw new Error(result.data?.error?.message || result.data?.error || 'No se pudo actualizar la vivienda.')
      }
      setProperties((current) => current[0]?.id === property.id ? [result.data, ...current.slice(1)] : current)
      setDecisionError((current) => current.startsWith('No se pudo actualizar') ? '' : current)
    } catch (failure) {
      if (requestVersion.current === request) {
        setDecisionError(failure.message || 'No se pudo actualizar la vivienda. Inténtalo de nuevo.')
      }
    } finally {
      propertyRefreshLock.current = false
    }
  }, [alertPropertyId, expireSession, loadProperties, preferencesOpen, properties.length, property, status])

  useVisiblePolling(() => refreshCurrentProperty())

  useEffect(() => {
    const controller = new AbortController()
    const task = window.setTimeout(() => {
      if (alertPropertyId) loadAlertProperty(alertPropertyId, controller.signal)
      else loadProperties(true, false)
    }, 0)
    return () => {
      window.clearTimeout(task)
      controller.abort()
      invalidateRequests()
    }
  }, [alertPropertyId, invalidateRequests, loadAlertProperty, loadProperties])

  function continueExploring() {
    if (!alertPropertyId) return
    skippedAlertId.current = alertPropertyId
    setStatus('loading')
    setProperties([])
    setRetryDecision(null)
    setDecisionError('')
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.delete('aviso')
      return next
    }, { replace: true })
  }

  async function handleDecision(decision = retryDecision) {
    if (!property || !decision || decisionLock.current) return
    decisionLock.current = true
    pointer.current = null
    setDragging(false)
    setOffset(decision === 'LIKE' ? 100 : -100)
    setDecisionBusy(true)
    setDecisionError('')
    try {
      const result = await decideProperty(property.id, decision)
      const confirmedDecision = result.data?.decision
      const validConfirmation =
        confirmedDecision?.listing_id === property.id &&
        confirmedDecision?.value === decision &&
        (decision === 'LIKE'
          ? result.data?.match?.listing_id === property.id && Boolean(result.data.match.id)
          : result.data?.match === null)
      if (result.ok && validConfirmation) {
        if (alertPropertyId) {
          continueExploring()
        } else {
          const remaining = properties.slice(1)
          setProperties(remaining)
          setRetryDecision(null)
          if (remaining.length === 0 && nextCursor.current) await loadProperties()
        }
      } else if (result.ok) {
        setDecisionError('El servidor no confirmó la decisión. Inténtalo de nuevo.')
        setRetryDecision(decision)
      } else if (result.status === 409) {
        setDecisionError('Esta vivienda ya tenía una decisión. Actualizando el explorador…')
        setRetryDecision(null)
        if (alertPropertyId) await loadAlertProperty(alertPropertyId)
        else await loadProperties(true)
      } else if (result.status === 401) {
        setDecisionError('Tu sesión ha caducado. Inicia sesión de nuevo.')
        await expireSession()
      } else {
        setDecisionError(result.data?.error || 'No se pudo guardar la decisión. Inténtalo de nuevo.')
        setRetryDecision(decision)
      }
    } catch {
      setDecisionError('No hay conexión para guardar la decisión. Comprueba tu conexión e inténtalo de nuevo.')
      setRetryDecision(decision)
    } finally {
      decisionLock.current = false
      setDecisionBusy(false)
      setOffset(0)
    }
  }

  function handlePointerDown(event) {
    if (decisionLock.current || pointer.current || !event.isPrimary || event.button !== 0 ||
        event.target.closest(INTERACTIVE)) return
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function handlePointerMove(event) {
    const start = pointer.current
    if (start?.id !== event.pointerId) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (!start.horizontal) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
        cancelSwipe(event)
        return
      }
      if (Math.abs(dx) < 10) return
      start.horizontal = true
      setDragging(true)
    }
    setOffset(Math.max(-160, Math.min(160, dx)))
  }

  function cancelSwipe(event) {
    if (pointer.current?.id !== event.pointerId) return
    pointer.current = null
    setDragging(false)
    setOffset(0)
  }

  function handlePointerUp(event) {
    const start = pointer.current
    if (start?.id !== event.pointerId) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (start.horizontal && Math.abs(dx) >= SWIPE_THRESHOLD && Math.abs(dx) > Math.abs(dy)) {
      handleDecision(dx > 0 ? 'LIKE' : 'PASS')
    } else {
      cancelSwipe(event)
    }
  }

  useEffect(() => {
    function handleKeyDown(event) {
        if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          event.target.closest?.('input, select, textarea, [contenteditable="true"]') ||
          (event.target.closest?.('button, a') && !event.target.closest?.('.buyer-swipe-card')) ||
          status !== 'ready' || !property || decisionLock.current) return
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault()
        handleDecision(event.key === 'ArrowRight' ? 'LIKE' : 'PASS')
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  })

  return (
    <main className="home-page home-page--buyer">
      <DashboardHeader />
      <div className="home-page__content buyer-explorer">
        <div className="buyer-filter-bar">
          <button type="button" className="buyer-filter-bar__button" onClick={() => setPreferencesOpen(true)}>
            Filtros
          </button>
        </div>
        {decisionError && (
          <div className="property-explorer__message property-explorer__message--error" role="alert">
            <p>{decisionError}</p>
            {retryDecision && (
              <button type="button" className="btn btn--ghost" onClick={() => handleDecision(retryDecision)}
                disabled={decisionBusy}>Reintentar</button>
            )}
          </div>
        )}
        {status === 'loading' && <p className="property-explorer__message">Cargando viviendas…</p>}
        {status === 'error' && (
          <div className="property-explorer__message property-explorer__message--error" role="alert">
            <p>{error}</p>
            <button type="button" className="btn btn--ghost"
              onClick={() => alertPropertyId ? loadAlertProperty(alertPropertyId) : loadProperties(true)}>Reintentar</button>
            {alertPropertyId && <button type="button" className="btn btn--ghost" onClick={continueExploring}>Continuar explorando</button>}
          </div>
        )}
        {status === 'unavailable' && (
          <div className="property-explorer__message" role="status">
            <p>Esta vivienda ya no está disponible en tu explorador. Puede que ya la hayas valorado, no esté activa o no coincida con tus filtros actuales.</p>
            <button type="button" className="btn btn--ghost" onClick={continueExploring}>Continuar explorando</button>
          </div>
        )}
        {status === 'ready' && !property && (
          <div className="property-explorer__message">
            <p>{'No hay más viviendas por explorar.'}</p>
            <RefreshButton label="Actualizar viviendas" onClick={() => loadProperties(true)} />
          </div>
        )}
        {status === 'ready' && property && (
          <div className="buyer-swipe-deck">
            {alertPropertyId && (
              <button type="button" className="btn btn--ghost" onClick={continueExploring} disabled={decisionBusy}>
                Continuar explorando
              </button>
            )}
            <article
              className={`property-card buyer-swipe-card${dragging ? ' buyer-swipe-card--dragging' : ''}`}
              style={{ '--swipe-offset': `${offset}px`, '--swipe-angle': `${offset / 14}deg` }}
              tabIndex={0}
              aria-label="Vivienda. Pulsa para ver los detalles o usa las flechas izquierda y derecha para descartar o mostrar interés."
              onClick={(event) => {
                if (!event.target.closest('button, a, input, select, textarea, summary')) openProperty()
              }}
              onKeyDown={(event) => {
                if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget) {
                  event.preventDefault()
                  openProperty()
                }
              }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={cancelSwipe}
              onLostPointerCapture={cancelSwipe}
              onDragStart={(event) => event.preventDefault()}
            >
              <PropertyGallery key={property.id} property={property} />
              {Math.abs(offset) > 20 && (
                <span className={`buyer-swipe-card__stamp buyer-swipe-card__stamp--${offset > 0 ? 'like' : 'pass'}`}
                  aria-hidden="true" style={{ opacity: Math.min(Math.abs(offset) / SWIPE_THRESHOLD, 1) }}>
                  {offset > 0 ? 'Me interesa' : 'Paso'}
                </span>
              )}
              <div className="property-card__body">
                <h2>{property.title}</h2>
                <PresentationProfileIdentity key={property.seller_id} uid={property.seller_id}
                  name={property.seller_name || 'Nombre no disponible'} hasPhoto={Boolean(property.seller_has_photo)} />
                <div className="property-card__actions">
                  <button type="button" className="swipe-btn swipe-btn--pass" onClick={() => handleDecision('PASS')}
                    disabled={decisionBusy} aria-label="No me interesa" title="No me interesa">✕</button>
                  <button type="button" className="swipe-btn swipe-btn--like" onClick={() => handleDecision('LIKE')}
                    disabled={decisionBusy} aria-label="Me interesa" title="Me interesa"><IconHeart /></button>
                </div>
                <PropertyDetails property={property} />
              </div>
            </article>
          </div>
        )}
      </div>
      {preferencesOpen && (
        <div className="preferences-modal" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setPreferencesOpen(false)
        }}>
          <SearchPreferencesForm
            inModal
            onCancel={() => setPreferencesOpen(false)}
            onSaved={() => {
              setPreferencesOpen(false)
              if (alertPropertyId) continueExploring()
              else loadProperties(true)
            }}
            onReset={() => alertPropertyId ? loadAlertProperty(alertPropertyId) : loadProperties(true)}
          />
        </div>
      )}
    </main>
  )
}
