import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { getExplorerListingDetail } from '../api/properties'
import { DashboardHeader } from '../components/DashboardHeader'
import { PresentationProfileIdentity } from '../components/PresentationProfileIdentity'
import { PropertyDetails, PropertyGallery, PropertyPrice } from '../components/PropertyDetails'
import { useAuth } from '../hooks/useAuth'
import { useVisiblePolling } from '../hooks/useVisiblePolling'

function errorMessage(data) {
  return data?.error?.message || data?.error || 'No se pudo cargar el inmueble. Inténtalo de nuevo.'
}

export function ExplorerListingPage() {
  const { propertyId } = useParams()
  const { expireSession } = useAuth()
  const [property, setProperty] = useState(null)
  const [status, setStatus] = useState('loading')
  const [error, setError] = useState('')
  const request = useRef(null)

  const load = useCallback(async () => {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    try {
      const result = await getExplorerListingDetail(propertyId, controller.signal)
      if (controller.signal.aborted) return
      if (result.status === 401) {
        await expireSession()
        return
      }
      if (result.status === 404) {
        setProperty(null)
        setError('Esta vivienda ya no está disponible en el explorador.')
        setStatus('error')
        return
      }
      if (!result.ok || result.data?.id !== propertyId) throw new Error(errorMessage(result.data))
      setProperty(result.data)
      setError('')
      setStatus('ready')
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure.message || 'No se pudo cargar el inmueble. Inténtalo de nuevo.')
        setStatus((currentStatus) => currentStatus === 'loading' ? 'error' : currentStatus)
      }
    } finally {
      if (request.current === controller) request.current = null
    }
  }, [expireSession, propertyId])

  useEffect(() => {
    let active = true
    Promise.resolve().then(() => {
      if (active) load()
    })
    return () => {
      active = false
      request.current?.abort()
      request.current = null
    }
  }, [load])

  useVisiblePolling(load)

  return (
    <main className="home-page home-page--buyer">
      <DashboardHeader />
      <div className="home-page__content">
        <Link className="btn btn--ghost uniform-action dashboard-back-link" to="/comprador/inicio">
          <span aria-hidden="true">&larr;</span> Volver al explorador
        </Link>
        {status === 'loading' && <p className="property-explorer__message" role="status">Cargando inmueble…</p>}
        {(status === 'error' || (error && status === 'ready')) && (
          <div className="property-explorer__message property-explorer__message--error" role="alert">
            <p>{error}</p>
            <button type="button" className="btn btn--ghost" onClick={() => {
              setStatus('loading')
              setError('')
              load()
            }}>
              Reintentar
            </button>
          </div>
        )}
        {property && (
          <article className="property-card explorer-listing">
            <PropertyGallery property={property} />
            <div className="property-card__body">
              <h1 className="home-page__title">{property.title}</h1>
              <p><strong><PropertyPrice value={property.price} monthly /></strong></p>
              <PresentationProfileIdentity key={property.seller_id} uid={property.seller_id}
                  name={property.seller_name || 'Nombre no disponible'} hasPhoto={Boolean(property.seller_has_photo)} />
              <PropertyDetails property={property} showPrice={false} />
            </div>
          </article>
        )}
      </div>
    </main>
  )
}
