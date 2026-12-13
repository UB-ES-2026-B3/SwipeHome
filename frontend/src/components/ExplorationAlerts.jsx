import { useEffect, useRef, useState } from 'react'
import { getExplorationAlerts, setExplorationAlerts } from '../api/properties'

export function ExplorationAlerts({ preferences }) {
  const [enabled, setEnabled] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const savingRef = useRef(false)

  useEffect(() => {
    let active = true
    async function load() {
      setLoading(true)
      setError('')
      try {
        const result = await getExplorationAlerts()
        if (!result.ok || typeof result.data?.enabled !== 'boolean') {
          if (active) setError(typeof result.data?.error === 'string' ? result.data.error : 'No se pudieron cargar los avisos.')
          return
        }
        if (active) setEnabled(result.data.enabled)
      } catch {
        if (active) setError('No hay conexión con el servidor. Inténtalo de nuevo.')
      } finally {
        if (active) setLoading(false)
      }
    }
    load()
    return () => { active = false }
  }, [attempt])

  async function change(enabledValue) {
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    setError('')
    setMessage('')
    try {
      const result = await setExplorationAlerts(enabledValue)
      if (!result.ok || typeof result.data?.enabled !== 'boolean') {
        setError(typeof result.data?.error === 'string' ? result.data.error : 'No se pudieron guardar los avisos.')
        return
      }
      setEnabled(result.data.enabled)
      setMessage(result.data.enabled ? 'Avisos activados.' : 'Avisos desactivados.')
    } catch {
      setError('No hay conexión con el servidor. Inténtalo de nuevo.')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const unrestricted = preferences && Object.entries(preferences).every(([key, value]) =>
    value == null || value === '' || (key === 'min_price' && Number(value) === 0))

  return (
    <section className="preferences-alerts" aria-labelledby="exploration-alerts-title">
      <h3 id="exploration-alerts-title">Avisos de nuevas viviendas</h3>
      <p>Recibe avisos cuando se publiquen nuevas viviendas compatibles con tus filtros guardados.</p>
      <p>Solo se evalúan publicaciones posteriores a la activación, con los filtros guardados vigentes al procesarlas. Cambiar o restablecer filtros no reevalúa avisos ya procesados; desactivar no elimina los avisos recibidos.</p>
      {unrestricted && <p>Sin filtros restrictivos recibirás avisos de nuevas viviendas sin restricciones.</p>}
      {loading ? <p role="status">Cargando avisos…</p> : enabled !== null && (
        <label className="preferences-alerts__toggle">
          <input type="checkbox" checked={enabled} disabled={saving}
            onChange={(event) => change(event.target.checked)} />
          Recibir avisos de nuevas viviendas
        </label>
      )}
      {saving && <p role="status">Guardando avisos…</p>}
      {message && <p role="status">{message}</p>}
      {error && <p className="preferences-form__error" role="alert">{error}</p>}
      {!loading && enabled === null && (
        <button type="button" className="btn btn--ghost" onClick={() => setAttempt((value) => value + 1)}>
          Reintentar
        </button>
      )}
    </section>
  )
}
