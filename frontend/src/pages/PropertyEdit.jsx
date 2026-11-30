import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { getPropertyForEditing } from '../api/properties'
import { DashboardHeader } from '../components/DashboardHeader'
import { PropertyPublish } from './PropertyPublish'

export function PropertyEdit() {
  const { propertyId } = useParams()
  const [property, setProperty] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const result = await getPropertyForEditing(propertyId, controller.signal)
        if (controller.signal.aborted) return
        if (!result.ok) throw new Error(result.data?.error || 'No se pudo cargar el inmueble.')
        if (!result.data?.can_edit || result.data?.has_pending_proposal || result.data?.availability === 'CLOSED') {
          throw new Error('Este inmueble no se puede editar por su estado o por una propuesta pendiente.')
        }
        setProperty(result.data)
      } catch (failure) {
        if (!controller.signal.aborted) {
          setError(failure instanceof TypeError ? 'No hay conexión con el servidor.' : failure.message)
        }
      }
    }
    load()
    return () => controller.abort()
  }, [propertyId])

  if (property) return <PropertyPublish property={property} />
  return (
    <main className="property-page">
      <DashboardHeader />
      {error ? <p role="alert">{error}</p> : <p role="status">Cargando inmueble…</p>}
      <Link className="btn btn--ghost" to="/vendedor/inmuebles">Volver a mis inmuebles</Link>
    </main>
  )
}
