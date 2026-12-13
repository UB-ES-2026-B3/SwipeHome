import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { changePropertyAvailability, getMyProperties } from '../api/properties'
import { DashboardHeader } from '../components/DashboardHeader'
import { PropertyDetails, PropertyGallery, PropertyPrice } from '../components/PropertyDetails'
import { RefreshButton } from '../components/RefreshButton'
import { useVisiblePolling } from '../hooks/useVisiblePolling'

const PAGE_SIZE = 6
const statusLabels = { ACTIVE: 'Activo', PAUSED: 'Pausado', CLOSED: 'Cerrado' }
const closureLabels = { WITHDRAWN: 'Retirado por el propietario', RENTED: 'Alquiler acordado' }

function PropertyCard({ property, busy, onAction }) {
  return (
    <article className="property-card seller-properties__card">
      <PropertyGallery property={property} coverOnly />
      <div className="property-card__body">
        <h2>{property.title}</h2>
        <p className="property-card__location">{property.city}</p>
        <p><strong><PropertyPrice value={property.price} monthly /></strong></p>
        <p>Estado: {statusLabels[property.availability] || property.availability}</p>
        {property.availability === 'CLOSED' && (
          <p>Motivo de cierre: {closureLabels[property.closure_reason] || property.closure_reason || 'No indicado'}</p>
        )}
        {property.has_pending_proposal && <p>Hay una propuesta pendiente; la gestión está bloqueada.</p>}
        <details className="seller-properties__details">
          <summary>Ver datos</summary>
          <PropertyDetails property={property} monthly showPrice={false} />
        </details>
        <div className="seller-matches__actions" aria-label={`Gestión de ${property.title}`}>
          {property.can_edit && !busy
            ? <Link className="btn btn--ghost" to={`/vendedor/inmuebles/${encodeURIComponent(property.id)}/editar`}>Editar inmueble</Link>
            : <button type="button" className="btn btn--ghost" disabled>Editar inmueble</button>}
          <button type="button" className="btn btn--ghost" disabled={!property.can_pause || busy}
            onClick={() => onAction(property, 'pausar')}>Pausar</button>
          <button type="button" className="btn btn--ghost" disabled={!property.can_reactivate || busy}
            onClick={() => onAction(property, 'reactivar')}>Reactivar</button>
          <button type="button" className="btn btn--ghost" disabled={!property.can_withdraw || busy}
            onClick={() => onAction(property, 'retirar')}>Retirar</button>
        </div>
      </div>
    </article>
  )
}

export function SellerPropertiesPage() {
  const [items, setItems] = useState([])
  const [status, setStatus] = useState('loading')
  const [error, setError] = useState('')
  const [operationNotice, setOperationNotice] = useState('')
  const [filter, setFilter] = useState('ALL')
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const loadLock = useRef(false)

  const load = useCallback(async (signal, quiet = false) => {
    if (loadLock.current) return false
    loadLock.current = true
    if (!quiet) {
      setStatus('loading')
      setError('')
    }
    try {
      const result = await getMyProperties(signal)
      if (signal?.aborted) return
      if (!result.ok) throw new Error(result.data?.error || 'No se pudieron cargar tus inmuebles.')
      if (!Array.isArray(result.data?.items)) throw new Error('La respuesta de inmuebles no es válida.')
      setItems(result.data.items)
      setError('')
      setOperationNotice('')
      setStatus('ready')
      return true
    } catch (failure) {
      if (signal?.aborted) return
      setError(failure instanceof TypeError ? 'No hay conexión con el servidor. Inténtalo de nuevo.' : failure.message)
      if (!quiet) setStatus('error')
      return false
    } finally {
      loadLock.current = false
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const task = window.setTimeout(() => load(controller.signal), 0)
    return () => {
      window.clearTimeout(task)
      controller.abort()
    }
  }, [load])

  useVisiblePolling(() => {
    if (!busyRef.current && status !== 'loading') load(undefined, true)
  })

  async function perform(request, action, property) {
    if (busyRef.current) return false
    busyRef.current = true
    setBusy(true)
    setError('')
    setOperationNotice('')
    try {
      const result = await request()
      if (!result.ok) {
        const fields = result.data?.errors
        throw new Error(result.status === 409
          ? 'El anuncio ha cambiado o ya no permite esta acción. Actualiza la lista antes de continuar.'
          : result.data?.error || (fields && Object.values(fields).join(' ')) || 'No se pudo completar la operación.')
      }
      const expectedState = { pausar: 'PAUSED', reactivar: 'ACTIVE', retirar: 'CLOSED' }[action]
      if (result.data?.id !== property.id || result.data?.availability !== expectedState ||
          !Number.isInteger(result.data?.version) || result.data.version <= property.version) {
        throw new Error('El servidor no confirmó el resultado de la operación. Actualiza la lista para comprobar el estado.')
      }
      const refreshed = await load()
      if (!refreshed) setOperationNotice('La operación fue confirmada, pero no se pudo actualizar la lista.')
      return refreshed
    } catch (failure) {
      setError(failure instanceof TypeError ? 'No hay conexión con el servidor. Inténtalo de nuevo.' : failure.message)
      return false
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  function act(property, action) {
    if (busyRef.current) return
    if (action === 'retirar' && !window.confirm(`¿Quieres retirar «${property.title}»? El anuncio se cerrará, no podrá reactivarse y conservará su historial.`)) return
    perform(() => changePropertyAvailability(property.id, action, property.version), action, property)
  }

  const filtered = filter === 'ALL' ? items : items.filter((item) => item.availability === filter)
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const currentPage = Math.min(page, pages)
  const visible = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)

  return (
    <main className="seller-dashboard">
      <DashboardHeader />
      <div className="seller-dashboard__content seller-properties">
        <div className="seller-dashboard__section-header">
          <h1>Mis inmuebles</h1>
          <Link className="seller-dashboard__publish" to="/publicar">Publicar inmueble</Link>
        </div>
        <label className="seller-properties__filter">
          Filtrar por estado
          <select value={filter} onChange={(event) => { setFilter(event.target.value); setPage(1) }}>
            <option value="ALL">Todos</option>
            <option value="ACTIVE">Activos</option>
            <option value="PAUSED">Pausados</option>
            <option value="CLOSED">Cerrados</option>
          </select>
        </label>
        {status === 'loading' && <p role="status">Cargando inmuebles…</p>}
        {error && <div className="seller-dashboard__message--error" role="alert">
          {operationNotice && <p>{operationNotice}</p>}
          <p>{error}</p>
          <RefreshButton
            disabled={busy}
            label={status === 'error' ? 'Reintentar' : 'Actualizar lista de inmuebles'}
            onClick={() => load()}
          />
        </div>}
        {status === 'ready' && filtered.length === 0 && (
          <p>{items.length === 0 ? 'Todavía no tienes inmuebles publicados.' : 'No hay inmuebles con este estado.'}</p>
        )}
        {status === 'ready' && visible.length > 0 && (
          <>
            <div className="seller-properties__grid">
              {visible.map((property) => (
                <PropertyCard key={property.id} property={property} busy={busy} onAction={act} />
              ))}
            </div>
            {pages > 1 && <nav className="seller-properties__pagination" aria-label="Paginación de inmuebles">
              <button type="button" className="btn btn--ghost" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Anterior</button>
              <span>Página {currentPage} de {pages}</span>
              <button type="button" className="btn btn--ghost" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}>Siguiente</button>
            </nav>}
          </>
        )}
      </div>
    </main>
  )
}
