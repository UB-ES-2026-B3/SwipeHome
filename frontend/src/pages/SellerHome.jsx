import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { getNotifications } from '../api/notifications'
import { getActiveProperties } from '../api/properties'
import { DashboardHeader } from '../components/DashboardHeader'
import { RefreshButton } from '../components/RefreshButton'
import { useVisiblePolling } from '../hooks/useVisiblePolling'

function formatNotificationDate(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('es-ES', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date)
}

function notificationMessage(notification) {
  if (notification.buyer?.name && notification.listing?.title) {
    return `${notification.buyer.name} ha mostrado interés en ${notification.listing.title}.`
  }
  return notification.message
}

/**
 * Inicio del Vendedor (/vendedor/inicio).
 * Destino de navegación tras un registro o login exitoso con rol SELLER.
 * Inicio del vendedor y acceso al formulario de publicación.
 */
export function SellerHome() {
  const [publishedProperties, setPublishedProperties] = useState([])
  const [propertiesStatus, setPropertiesStatus] = useState('loading')
  const [propertiesError, setPropertiesError] = useState('')
  const [notifications, setNotifications] = useState([])
  const [nextCursor, setNextCursor] = useState(null)
  const nextCursorRef = useRef(null)
  const [notificationsStatus, setNotificationsStatus] = useState('loading')
  const [notificationsError, setNotificationsError] = useState('')
  const propertiesRequest = useRef(false)
  const notificationsRequest = useRef(false)

  const loadPublishedProperties = useCallback(async (quiet = false) => {
    if (propertiesRequest.current) return
    propertiesRequest.current = true
    if (!quiet) {
      setPropertiesStatus('loading')
      setPropertiesError('')
    }
    try {
      const result = await getActiveProperties()
      if (!result.ok) {
        setPropertiesError(result.data?.error || 'No se pudieron cargar tus inmuebles.')
        if (!quiet) setPropertiesStatus('error')
        return
      }
      setPublishedProperties(result.data.properties || [])
      setPropertiesError('')
      setPropertiesStatus('ready')
    } catch {
      setPropertiesError('No hay conexión con el servidor. Inténtalo de nuevo.')
      if (!quiet) setPropertiesStatus('error')
    } finally {
      propertiesRequest.current = false
    }
  }, [])

  const loadNotifications = useCallback(async (reset = true, quiet = false) => {
    if (notificationsRequest.current) return
    notificationsRequest.current = true
    if (!quiet) {
      setNotificationsStatus('loading')
      setNotificationsError('')
    }
    try {
      const result = await getNotifications(reset ? {} : { cursor: nextCursorRef.current })
      if (!result.ok) {
        setNotificationsError(result.data?.error || 'No se pudieron cargar los avisos.')
        if (!quiet) setNotificationsStatus('error')
        return
      }
      const items = result.data.items || []
      setNotifications((current) => {
        if (!reset) return [...current, ...items]
        const currentIds = new Set(items.map((notification) => notification.id))
        return [...items, ...current.filter((notification) => !currentIds.has(notification.id))]
      })
      setNextCursor(result.data.next_cursor)
      nextCursorRef.current = result.data.next_cursor
      setNotificationsError('')
      setNotificationsStatus('ready')
    } catch {
      setNotificationsError('No hay conexión con el servidor. Inténtalo de nuevo.')
      if (!quiet) setNotificationsStatus('error')
    } finally {
      notificationsRequest.current = false
    }
  }, [])

  useEffect(() => {
    const task = window.setTimeout(() => {
      loadPublishedProperties()
      loadNotifications()
    }, 0)
    return () => window.clearTimeout(task)
  }, [loadNotifications, loadPublishedProperties])

  useVisiblePolling(() => {
    loadPublishedProperties(true)
    loadNotifications(true, true)
  })

  return (
    <main className="seller-dashboard">
      <DashboardHeader />

      <div className="seller-dashboard__content">
        <section className="seller-dashboard__list" aria-labelledby="published-properties-title">
          <nav className="seller-dashboard__home-actions seller-matches__actions" aria-label="Acciones de inmuebles">
            <Link className="seller-dashboard__publish" to="/publicar">Publicar</Link>
            <Link className="btn btn--ghost uniform-action" to="/vendedor/matches">Candidatos y Matches</Link>
          </nav>
          <div className="seller-dashboard__section-header">
            <h1 id="published-properties-title">Mis inmuebles publicados</h1>
            <RefreshButton
              onClick={loadPublishedProperties}
              disabled={propertiesStatus === 'loading'}
              label="Actualizar inmuebles"
            />
          </div>
          {propertiesStatus === 'loading' && (
            <p className="seller-dashboard__message">Cargando inmuebles…</p>
          )}
          {propertiesError && (
            <div className="seller-dashboard__message seller-dashboard__message--error" role="alert">
              <p>{propertiesError}</p>
              <button type="button" className="btn btn--ghost" onClick={loadPublishedProperties}>
                Reintentar
              </button>
            </div>
          )}
          {propertiesStatus === 'ready' && publishedProperties.length > 0 ? (
            <ul>
              {publishedProperties.map((property) => (
                <li className="seller-dashboard__property" key={property.id}>
                  <span>{property.title}</span>
                  <span>
                    {property.requests || 0} {property.requests === 1 ? 'solicitud' : 'solicitudes'}
                  </span>
                </li>
              ))}
            </ul>
          ) : propertiesStatus === 'ready' ? (
            <div className="seller-dashboard__empty">
              <strong>Sin inmuebles publicados</strong>
              <span>0 solicitudes</span>
            </div>
          ) : null}
        </section>

        <section className="seller-dashboard__notifications" aria-labelledby="notifications-title">
          <div className="seller-dashboard__section-header">
            <h2 id="notifications-title">Avisos</h2>
            <RefreshButton
              onClick={() => loadNotifications()}
              disabled={notificationsStatus === 'loading'}
              label="Actualizar avisos"
            />
          </div>
          {notificationsStatus === 'loading' && (
            <p className="seller-dashboard__message">Cargando avisos…</p>
          )}
          {notificationsError && (
            <div className="seller-dashboard__message seller-dashboard__message--error" role="alert">
              <p>{notificationsError}</p>
              <button type="button" className="btn btn--ghost" onClick={() => loadNotifications()}>
                Reintentar
              </button>
            </div>
          )}
          {notificationsStatus === 'ready' && notifications.length === 0 && (
            <p className="seller-dashboard__message">
              Todavía no has recibido intereses en tus viviendas.
            </p>
          )}
          {notificationsStatus === 'ready' && notifications.length > 0 && (
            <>
              <ul className="seller-dashboard__notifications-list">
                {notifications.map((notification) => (
                  <li className="seller-dashboard__notification" key={notification.id}>
                    <p>{notificationMessage(notification)}</p>
                    <time dateTime={notification.created_at}>
                      {formatNotificationDate(notification.created_at)}
                    </time>
                  </li>
                ))}
              </ul>
              {nextCursor && (
                <button
                  type="button"
                  className="btn btn--ghost seller-dashboard__load-more"
                  onClick={() => loadNotifications(false)}
                  disabled={notificationsStatus === 'loading'}
                >
                  Cargar más
                </button>
              )}
            </>
          )}
        </section>
      </div>
    </main>
  )
}
