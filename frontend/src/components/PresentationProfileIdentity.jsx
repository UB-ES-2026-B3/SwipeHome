import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { getPresentation, getPresentationPhoto } from '../api/presentation'
import { useAuth } from '../hooks/useAuth'
import { ProfilePortrait } from './ProfilePortrait'

const ROLE_LABELS = { BUYER: 'Comprador', SELLER: 'Vendedor' }

function errorText(data) {
  return data?.error?.message || data?.error || 'No se pudo cargar la presentación. Inténtalo de nuevo.'
}

export function PresentationProfileIdentity({ uid, name = 'esta persona', hasPhoto }) {
  const { expireSession } = useAuth()
  const [open, setOpen] = useState(false)
  const [profile, setProfile] = useState(null)
  const [photo, setPhoto] = useState(null)
  const [loading, setLoading] = useState(Boolean(uid))
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  const loadProfile = hasPhoto === undefined || open
  useEffect(() => {
    if (!uid || !loadProfile) return undefined
    const controller = new AbortController()

    async function load() {
      setLoading(true)
      setError('')
      setProfile(null)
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
      } catch (loadError) {
        if (!controller.signal.aborted) setError(loadError.message || 'No se pudo cargar la presentación.')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }

    load()
    return () => controller.abort()
  }, [expireSession, uid, attempt, loadProfile])

  const showPhoto = profile && profile.id === uid ? Boolean(profile.photo_url) : hasPhoto
  useEffect(() => {
    if (!uid || !showPhoto) return undefined
    const controller = new AbortController()
    let url
    async function loadPhoto() {
      try {
        const image = await getPresentationPhoto(uid, controller.signal)
        if (controller.signal.aborted) return
        if (image.status === 401) return await expireSession()
        if (image.ok && image.data instanceof Blob) {
          url = URL.createObjectURL(image.data)
          setPhoto(url)
        }
      } catch {
        // La presentación sigue disponible con la inicial.
      }
    }
    loadPhoto()
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
      setPhoto(null)
    }
  }, [expireSession, uid, showPhoto])

  const displayName = name

  return (
    <>
      <span className="presentation-profile-identity">
        <ProfilePortrait src={photo} name={displayName} decorative />
        {uid
          ? <button type="button" className="presentation-profile-identity__name"
            aria-label={`Ver presentación de ${displayName}`} onClick={() => setOpen(true)}>
            {displayName}
          </button>
          : <span className="presentation-profile-identity__name">{displayName}</span>}
      </span>
      {open && createPortal(
        <PresentationProfileDialog
          profile={profile}
          photo={photo}
          loading={loading}
          error={error}
          onRetry={() => setAttempt((value) => value + 1)}
          onClose={() => setOpen(false)}
        />,
        document.body,
      )}
    </>
  )
}

function PresentationProfileDialog({ profile, photo, loading, error, onRetry, onClose }) {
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
            <button type="button" className="btn btn--ghost" onClick={onRetry}>Reintentar</button>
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
