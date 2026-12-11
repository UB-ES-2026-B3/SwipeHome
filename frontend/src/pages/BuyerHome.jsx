import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { decideProperty, exploreProperties, getExplorerListingDetail } from '../api/properties'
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
  const propertyRefreshLock = useRef(false)
  const loadingLock = useRef(false)
  const nextCursor = useRef(null)

  const property = properties[0]

  function openProperty() {
    if (property) navigate(`/inmuebles/${encodeURIComponent(property.id)}`)
  }

  const loadProperties = useCallback(async (reset = false, showLoading = true) => {
    if (loadingLock.current) return
    loadingLock.current = true
    if (reset) nextCursor.current = null
    if (showLoading) {
      setStatus('loading')
      setError('')
    }
    try {
      const result = await exploreProperties(reset ? null : nextCursor.current)
      if (!result.ok) {
        if (result.status === 401) {
          await expireSession()
          return
        }
        setError(result.data?.error || 'No se pudieron cargar las viviendas.')
        setStatus('error')
        return
      }
      const items = result.data.items || []
      setProperties((current) => reset ? items : [...current, ...items])
      nextCursor.current = result.data.next_cursor || null
      setStatus('ready')
    } catch {
      setError('No hay conexión con el servidor. Inténtalo de nuevo.')
      setStatus('error')
    } finally {
      loadingLock.current = false
    }
  }, [expireSession])

  const refreshCurrentProperty = useCallback(async () => {
    if (preferencesOpen || decisionLock.current || propertyRefreshLock.current || status === 'loading') return
    if (status === 'error' || !property) {
      await loadProperties(true, false)
      return
    }

    propertyRefreshLock.current = true
    try {
      const result = await getExplorerListingDetail(property.id)
      if (result.status === 401) {
        await expireSession()
        return
      }
      if (result.status === 404) {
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
      setDecisionError(failure.message || 'No se pudo actualizar la vivienda. Inténtalo de nuevo.')
    } finally {
      propertyRefreshLock.current = false
    }
  }, [expireSession, loadProperties, preferencesOpen, properties.length, property, status])

  useVisiblePolling(() => refreshCurrentProperty())

  useEffect(() => {
    const task = window.setTimeout(() => loadProperties(true, false), 0)
    return () => window.clearTimeout(task)
  }, [loadProperties])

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
        const remaining = properties.slice(1)
        setProperties(remaining)
        setRetryDecision(null)
        if (remaining.length === 0 && nextCursor.current) await loadProperties()
      } else if (result.ok) {
        setDecisionError('El servidor no confirmó la decisión. Inténtalo de nuevo.')
        setRetryDecision(decision)
      } else if (result.status === 409) {
        setDecisionError('Esta vivienda ya tenía una decisión. Actualizando el explorador…')
        setRetryDecision(null)
        await loadProperties(true)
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
            <button type="button" className="btn btn--ghost" onClick={() => loadProperties(true)}>Reintentar</button>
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
                <PresentationProfileIdentity uid={property.seller_id} name={property.seller_name || 'Vendedor'} />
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
              loadProperties(true)
            }}
            onReset={() => loadProperties(true)}
          />
        </div>
      )}
    </main>
  )
}
