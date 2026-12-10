import { useEffect, useState } from 'react'
import { getPresentation, getPresentationPhoto } from '../api/presentation'
import { useAuth } from '../hooks/useAuth'
import { ProfilePortrait } from './ProfilePortrait'

const ROLE_LABELS = { BUYER: 'Comprador', SELLER: 'Vendedor' }

function errorText(data) {
  return data?.error?.message || data?.error || 'No se pudo cargar la presentación. Inténtalo de nuevo.'
}

export function PresentationProfileButton({ uid, name = 'esta persona' }) {
  const [open, setOpen] = useState(false)

  if (!uid) return null
  return (
    <>
      <button type="button" className="btn btn--ghost uniform-action"
        aria-label={`Ver presentación de ${name}`} onClick={() => setOpen(true)}>
        Ver presentación
      </button>
      {open && <PresentationProfileDialog uid={uid} onClose={() => setOpen(false)} />}
    </>
  )
}

function PresentationProfileDialog({ uid, onClose }) {
  const { expireSession } = useAuth()
  const [profile, setProfile] = useState(null)
  const [photo, setPhoto] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let photoUrl = null

    async function load() {
      setLoading(true)
      setError('')
      setProfile(null)
      setPhoto(null)
      try {
        const result = await getPresentation(uid, controller.signal)
        if (controller.signal.aborted) return
        if (result.status === 401) {
          await expireSession()
          return
        }
        if (result.status === 404) throw new Error('No tienes acceso a esta presentación o el perfil ya no está disponible.')
        if (!result.ok || !result.data?.id || result.data.id !== uid) throw new Error(errorText(result.data))
        setProfile(result.data)

        if (result.data.photo_url) {
          const image = await getPresentationPhoto(uid, controller.signal)
          if (controller.signal.aborted) return
          if (image.status === 401) {
            await expireSession()
            return
          }
          if (!image.ok || !(image.data instanceof Blob)) throw new Error('No se pudo cargar la fotografía.')
          photoUrl = URL.createObjectURL(image.data)
          setPhoto(photoUrl)
        }
      } catch (loadError) {
        if (!controller.signal.aborted) setError(loadError.message || 'No se pudo cargar la presentación.')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }

    load()
    return () => {
      controller.abort()
      if (photoUrl) URL.revokeObjectURL(photoUrl)
    }
  }, [expireSession, uid, attempt])

  useEffect(() => {
    function closeOnEscape(event) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onClose])

  return (
    <div className="presentation-modal" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <section className="presentation-modal__dialog" role="dialog" aria-modal="true"
        aria-labelledby="presentation-title">
        <button type="button" className="presentation-modal__close" aria-label="Cerrar presentación"
          onClick={onClose}>×</button>
        {loading && <p className="property-explorer__message" role="status">Cargando presentación…</p>}
        {error && (
          <div className="property-explorer__message property-explorer__message--error" role="alert">
            <p>{error}</p>
            <button type="button" className="btn btn--ghost" onClick={() => setAttempt((value) => value + 1)}>
              Reintentar
            </button>
          </div>
        )}
        {!loading && profile && !error && (
          <div className="presentation-profile">
            <ProfilePortrait src={photo} name={profile.name} className="profile-portrait--large" />
            <h2 id="presentation-title">{profile.name}</h2>
            <p className="presentation-profile__role">{ROLE_LABELS[profile.role] || 'Usuario'}</p>
            <p className="presentation-profile__bio">
              {profile.bio || 'Este usuario todavía no ha añadido una presentación.'}
            </p>
          </div>
        )}
      </section>
    </div>
  )
}
