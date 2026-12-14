import { useEffect, useRef, useState } from 'react'
import { changePassword, updateProfile } from '../api/auth'
import {
  deletePresentationPhoto,
  getOwnPresentation,
  getPresentationPhoto,
  updatePresentationBio,
  uploadPresentationPhoto,
} from '../api/presentation'
import { FormField } from '../components/FormField'
import { DashboardHeader } from '../components/DashboardHeader'
import { ProfilePortrait } from '../components/ProfilePortrait'
import { SearchPreferencesForm } from '../components/SearchPreferencesForm'
import { useAuth } from '../hooks/useAuth'

const ROLE_LABELS = { BUYER: 'Comprador', SELLER: 'Vendedor' }

function validateProfile({ name, email }) {
  const errors = {}
  const trimmedName = name.trim()
  const trimmedEmail = email.trim().toLowerCase()

  if (!trimmedName) errors.name = 'El nombre es obligatorio.'
  else if (trimmedName.length < 2 || trimmedName.length > 80) {
    errors.name = 'El nombre debe tener entre 2 y 80 caracteres.'
  }
  if (!trimmedEmail) errors.email = 'El email es obligatorio.'
  else if (
    trimmedEmail.length > 254 ||
    /\s/.test(trimmedEmail) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)
  ) {
    errors.email = 'Introduce un email válido.'
  }
  return errors
}

function validatePassword({ currentPassword, newPassword, confirmation }) {
  const errors = {}
  if (!currentPassword) errors.current_password = 'Introduce tu contraseña actual.'
  if (!newPassword) errors.new_password = 'Introduce una nueva contraseña.'
  else if (newPassword.length < 15 || newPassword.length > 128) {
    errors.new_password = 'La nueva contraseña debe tener entre 15 y 128 caracteres.'
  } else if (newPassword === currentPassword) {
    errors.new_password = 'La nueva contraseña debe ser diferente de la actual.'
  }
  if (!confirmation) errors.confirmation = 'Confirma la nueva contraseña.'
  else if (confirmation !== newPassword) {
    errors.confirmation = 'La confirmación debe coincidir con la nueva contraseña.'
  }
  return errors
}

function apiError(data, fallback) {
  return data?.error?.message || data?.error || fallback
}

async function validatePhoto(file) {
  if (file.size > 5 * 1024 * 1024) return 'La fotografía no puede superar 5 MiB.'
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const isJpeg = file.type === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  const isPng = file.type === 'image/png' &&
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((value, index) => bytes[index] === value)
  const isWebp = file.type === 'image/webp' &&
    String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  if (!isJpeg && !isPng && !isWebp) return 'Selecciona una imagen JPEG, PNG o WebP válida.'
  return ''
}

export function ProfilePage() {
  const { user, loading, setUser, loggingOut, expireSession } = useAuth()
  const [profile, setProfile] = useState({ name: user?.name || '', email: user?.email || '' })
  const [profileErrors, setProfileErrors] = useState({})
  const [profileMessage, setProfileMessage] = useState(null)
  const [savingProfile, setSavingProfile] = useState(false)
  const [passwords, setPasswords] = useState({
    currentPassword: '',
    newPassword: '',
    confirmation: '',
  })
  const [passwordErrors, setPasswordErrors] = useState({})
  const [passwordMessage, setPasswordMessage] = useState(null)
  const [savingPassword, setSavingPassword] = useState(false)
  const [visiblePasswords, setVisiblePasswords] = useState({
    current: false,
    new: false,
    confirmation: false,
  })
  const [preferencesOpen, setPreferencesOpen] = useState(false)
  const [bio, setBio] = useState('')
  const [savedBio, setSavedBio] = useState('')
  const [savedPhotoUrl, setSavedPhotoUrl] = useState(null)
  const [savedPhotoSrc, setSavedPhotoSrc] = useState(null)
  const [selectedPhoto, setSelectedPhoto] = useState(null)
  const [photoPreview, setPhotoPreview] = useState(null)
  const [presentationLoading, setPresentationLoading] = useState(true)
  const [presentationError, setPresentationError] = useState('')
  const [presentationAttempt, setPresentationAttempt] = useState(0)
  const [bioError, setBioError] = useState('')
  const [bioMessage, setBioMessage] = useState('')
  const [savingBio, setSavingBio] = useState(false)
  const [photoError, setPhotoError] = useState('')
  const [photoMessage, setPhotoMessage] = useState('')
  const [savingPhoto, setSavingPhoto] = useState(false)
  const bioLock = useRef(false)
  const photoLock = useRef(false)
  const initialPhoto = useRef(null)

  useEffect(() => {
    if (!user?.uid) return undefined
    const controller = new AbortController()

    async function loadPhoto() {
      const request = new AbortController()
      initialPhoto.current = request
      try {
        const image = await getPresentationPhoto(user.uid, request.signal)
        if (request.signal.aborted) return
        if (image.status === 401) return await expireSession()
        if (!image.ok || !(image.data instanceof Blob)) throw new Error()
        setSavedPhotoSrc(URL.createObjectURL(image.data))
      } catch {
        if (!request.signal.aborted) setPhotoError('No se pudo cargar la fotografía guardada.')
      }
    }

    async function loadPresentation() {
      try {
        const result = await getOwnPresentation(controller.signal)
        if (controller.signal.aborted) return
        if (result.status === 401) {
          await expireSession()
          return
        }
        if (!result.ok || result.data?.uid !== user.uid) throw new Error(apiError(result.data, 'No se pudo cargar la presentación.'))
        setBio(result.data.bio || '')
        setSavedBio(result.data.bio || '')
        setSavedPhotoUrl(result.data.photo_url || null)
        if (result.data.photo_url) loadPhoto()
      } catch (error) {
        if (controller.signal.aborted) return
        setPresentationError(error.message || 'No se pudo cargar la presentación.')
      } finally {
        if (!controller.signal.aborted) setPresentationLoading(false)
      }
    }

    loadPresentation()
    return () => {
      controller.abort()
      initialPhoto.current?.abort()
    }
  }, [expireSession, user?.uid, presentationAttempt])

  useEffect(() => () => {
    if (photoPreview) URL.revokeObjectURL(photoPreview)
  }, [photoPreview])

  useEffect(() => () => {
    if (savedPhotoSrc) URL.revokeObjectURL(savedPhotoSrc)
  }, [savedPhotoSrc])

  if (loading) {
    return <div className="page-loading" aria-label="Cargando perfil"><div className="page-loading__spinner" /></div>
  }

  if (!user) return null

  function resetProfile() {
    setProfile({ name: user.name, email: user.email })
    setProfileErrors({})
    setProfileMessage(null)
  }

  async function handleProfileSubmit(event) {
    event.preventDefault()
    const errors = validateProfile(profile)
    setProfileErrors(errors)
    setProfileMessage(null)
    if (Object.keys(errors).length) return

    if (loggingOut) return
    setSavingProfile(true)
    try {
      const result = await updateProfile({
        name: profile.name.trim(),
        email: profile.email.trim().toLowerCase(),
      })
      if (result.ok) {
        const { reauthentication_required: reauthenticationRequired, ...updatedProfile } = result.data
        setUser(updatedProfile)
        setProfile({ name: updatedProfile.name, email: updatedProfile.email })
        setProfileMessage(
          reauthenticationRequired
            ? 'Cambios guardados, pero no se pudo mantener la sesión. Inicia sesión de nuevo.'
            : 'Cambios guardados correctamente.',
        )
      } else if (result.status === 400) {
        setProfileErrors(result.data?.errors || {})
      } else if (result.status === 409) {
        setProfileErrors({ email: 'Este email ya está registrado.' })
      } else {
        setProfileMessage(apiError(result.data, 'No se pudieron guardar los cambios.'))
      }
    } catch {
      setProfileMessage('No hay conexión con el servidor. Inténtalo de nuevo.')
    } finally {
      setSavingProfile(false)
    }
  }

  async function handlePasswordSubmit(event) {
    event.preventDefault()
    const errors = validatePassword(passwords)
    setPasswordErrors(errors)
    setPasswordMessage(null)
    if (Object.keys(errors).length) return

    if (loggingOut) return
    setSavingPassword(true)
    try {
      const result = await changePassword(passwords.currentPassword, passwords.newPassword)
      if (result.ok) {
        setPasswords({ currentPassword: '', newPassword: '', confirmation: '' })
        setVisiblePasswords({ current: false, new: false, confirmation: false })
        setPasswordMessage(
          result.data?.reauthentication_required
            ? 'La contraseña se cambió, pero no se pudo mantener la sesión. Inicia sesión de nuevo con la contraseña nueva.'
            : 'Contraseña actualizada correctamente.',
        )
      } else if (result.status === 400) {
        setPasswordErrors(result.data?.errors || {})
      } else {
        setPasswordMessage(apiError(result.data, 'No se pudo cambiar la contraseña.'))
      }
    } catch {
      setPasswordMessage('No hay conexión con el servidor. Inténtalo de nuevo.')
    } finally {
      setSavingPassword(false)
    }
  }

  async function handleBioSubmit(event) {
    event.preventDefault()
    if (bioLock.current || loggingOut) return
    if (Array.from(bio).length > 1000) {
      setBioError('La presentación no puede superar 1000 caracteres.')
      setBioMessage('')
      return
    }
    bioLock.current = true
    setSavingBio(true)
    setBioError('')
    setBioMessage('')
    try {
      const result = await updatePresentationBio(bio)
      if (result.status === 401) {
        await expireSession()
      } else if (result.ok) {
        setBio(result.data.bio || '')
        setSavedBio(result.data.bio || '')
        setBioMessage('Presentación guardada correctamente.')
      } else {
        setBioError(result.data?.errors?.bio || apiError(result.data, 'No se pudo guardar la presentación.'))
      }
    } catch {
      setBioError('No hay conexión con el servidor. Inténtalo de nuevo.')
    } finally {
      bioLock.current = false
      setSavingBio(false)
    }
  }

  async function handlePhotoSelect(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setPhotoError('')
    setPhotoMessage('')
    try {
      const validationError = await validatePhoto(file)
      if (validationError) {
        setSelectedPhoto(null)
        setPhotoPreview(null)
        setPhotoError(validationError)
        return
      }
      setSelectedPhoto(file)
      setPhotoPreview(URL.createObjectURL(file))
    } catch {
      setPhotoError('No se pudo comprobar el archivo seleccionado.')
    }
  }

  function cancelPhotoSelection() {
    setSelectedPhoto(null)
    setPhotoPreview(null)
    setPhotoError('')
    setPhotoMessage('')
  }

  async function handlePhotoUpload() {
    if (!selectedPhoto || photoLock.current || loggingOut) return
    photoLock.current = true
    setSavingPhoto(true)
    setPhotoError('')
    setPhotoMessage('')
    try {
      const result = await uploadPresentationPhoto(selectedPhoto)
      if (result.status === 401) {
        await expireSession()
      } else if (!result.ok) {
        setPhotoError(apiError(result.data, 'No se pudo guardar la fotografía.'))
      } else {
        initialPhoto.current?.abort()
        setSavedPhotoSrc(null)
        setSavedPhotoUrl(result.data?.photo_url || null)
        setSelectedPhoto(null)
        setPhotoPreview(null)
        setPhotoMessage('Fotografía guardada correctamente.')
        const image = await getPresentationPhoto(user.uid)
        if (image.status === 401) {
          await expireSession()
        } else if (!image.ok || !(image.data instanceof Blob)) {
          setPhotoError('La fotografía se guardó, pero no se pudo mostrar. Actualiza la página para volver a cargarla.')
        } else {
          setSavedPhotoSrc(URL.createObjectURL(image.data))
        }
      }
    } catch {
      setPhotoError('No hay conexión con el servidor. Inténtalo de nuevo.')
    } finally {
      photoLock.current = false
      setSavingPhoto(false)
    }
  }

  async function handlePhotoDelete() {
    if (!savedPhotoUrl || photoLock.current || loggingOut) return
    photoLock.current = true
    setSavingPhoto(true)
    setPhotoError('')
    setPhotoMessage('')
    try {
      const result = await deletePresentationPhoto()
      if (result.status === 401) {
        await expireSession()
      } else if (!result.ok) {
        setPhotoError(apiError(result.data, 'No se pudo eliminar la fotografía.'))
      } else {
        initialPhoto.current?.abort()
        setSavedPhotoUrl(null)
        setSavedPhotoSrc(null)
        setSelectedPhoto(null)
        setPhotoPreview(null)
        setPhotoMessage('Fotografía eliminada correctamente.')
      }
    } catch {
      setPhotoError('No hay conexión con el servidor. Inténtalo de nuevo.')
    } finally {
      photoLock.current = false
      setSavingPhoto(false)
    }
  }

  function changeBio(value) {
    setBio(value)
    setBioMessage('')
    setBioError('')
  }

  function cancelBioEdit() {
    setBio(savedBio)
    setBioError('')
    setBioMessage('')
  }

  function retryPresentationLoad() {
    setPresentationLoading(true)
    setPresentationError('')
    setBio('')
    setSavedBio('')
    setSavedPhotoUrl(null)
    setSavedPhotoSrc(null)
    setPresentationAttempt((attempt) => attempt + 1)
  }

  return (
    <main className="profile-page">
      <DashboardHeader />

      <div className="profile-page__content">
        <h1>¡Hola, {user.name}!</h1>
        <p className="profile-page__subtitle">Consulta y actualiza tus datos de cuenta.</p>

        <section className="profile-card" aria-labelledby="account-data-title">
          <h2 id="account-data-title">Datos de la cuenta</h2>
          <form onSubmit={handleProfileSubmit} noValidate>
            {profileMessage && <div className="profile-message" role="status">{profileMessage}</div>}
            <FormField id="profile-name" label="Nombre" name="name" value={profile.name}
              onChange={(event) => setProfile({ ...profile, name: event.target.value })}
              error={profileErrors.name} maxLength={80} disabled={loggingOut} />
            <FormField id="profile-email" label="Email" type="email" name="email" value={profile.email}
              onChange={(event) => setProfile({ ...profile, email: event.target.value })}
              error={profileErrors.email} maxLength={254} disabled={loggingOut} />
            <div className="profile-role">
              <span className="form-field__label">Rol</span>
              <strong>{ROLE_LABELS[user.role]}</strong>
            </div>
            <div className="profile-actions">
              <button type="submit" className="btn btn--red" disabled={savingProfile || savingPassword || loggingOut}>
                {savingProfile ? 'Guardando…' : 'Guardar cambios'}
              </button>
              <button type="button" className="btn btn--ghost" onClick={resetProfile} disabled={savingProfile || savingPassword || loggingOut}>
                Cancelar
              </button>
            </div>
          </form>
        </section>

        <section className="profile-card presentation-editor" aria-labelledby="presentation-editor-title">
          <h2 id="presentation-editor-title">Mi presentación</h2>
          {presentationLoading && <p role="status">Cargando presentación…</p>}
          {presentationError && (
            <div className="profile-message profile-message--error" role="alert">
              <p>{presentationError}</p>
              <button type="button" className="btn btn--ghost" disabled={presentationLoading || loggingOut}
                onClick={retryPresentationLoad}>
                Reintentar
              </button>
            </div>
          )}
          {!presentationLoading && !presentationError && (
            <>
              <form onSubmit={handleBioSubmit} noValidate>
                {bioMessage && <div className="profile-message" role="status">{bioMessage}</div>}
                {bioError && <p className="profile-field-error" role="alert">{bioError}</p>}
                <label className="form-field__label" htmlFor="profile-bio">Presentación</label>
                <textarea id="profile-bio" className="form-field__input presentation-editor__bio"
                  value={bio} rows={5} onChange={(event) => changeBio(event.target.value)}
                  disabled={savingBio || loggingOut} aria-describedby="profile-bio-counter" />
                <span className="presentation-editor__counter" id="profile-bio-counter">
                  {Array.from(bio).length}/1000 caracteres
                </span>
                <button type="submit" className="btn btn--red" disabled={savingBio || savingPhoto || loggingOut}>
                  {savingBio ? 'Guardando…' : 'Guardar presentación'}
                </button>
                {bio !== savedBio && (
                  <button type="button" className="btn btn--ghost" disabled={savingBio || loggingOut}
                    onClick={cancelBioEdit}>Cancelar cambios de presentación</button>
                )}
              </form>

              <div className="presentation-editor__photo">
                <h3>Fotografía</h3>
                <div className="presentation-editor__photo-preview">
                  <ProfilePortrait src={photoPreview || savedPhotoSrc} name={user.name} className="profile-portrait--large" />
                  <div>
                    <p>{savedPhotoUrl ? 'Fotografía de perfil' : 'No has añadido una fotografía.'}</p>
                    <label className="btn btn--ghost presentation-editor__file-button" htmlFor="profile-photo">
                      Seleccionar fotografía
                    </label>
                    <input id="profile-photo" className="presentation-editor__file-input" type="file"
                      accept="image/jpeg,image/png,image/webp" onChange={handlePhotoSelect}
                      disabled={savingPhoto || loggingOut} />
                  </div>
                </div>
                <p className="presentation-editor__hint">JPEG, PNG o WebP · Máximo 5 MiB</p>
                {photoError && <p className="profile-field-error" role="alert">{photoError}</p>}
                {photoMessage && <div className="profile-message" role="status">{photoMessage}</div>}
                <div className="profile-actions">
                  {selectedPhoto && (
                    <>
                      <button type="button" className="btn btn--red" onClick={handlePhotoUpload}
                        disabled={savingPhoto || savingBio || loggingOut}>
                        {savingPhoto ? 'Guardando…' : 'Guardar fotografía'}
                      </button>
                      <button type="button" className="btn btn--ghost" onClick={cancelPhotoSelection}
                        disabled={savingPhoto || loggingOut}>Cancelar selección</button>
                    </>
                  )}
                  {savedPhotoUrl && !selectedPhoto && (
                    <button type="button" className="btn btn--ghost" onClick={handlePhotoDelete}
                      disabled={savingPhoto || savingBio || loggingOut}>
                      {savingPhoto ? 'Actualizando…' : 'Eliminar fotografía'}
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </section>

        {user.role === 'BUYER' && (
          <section className="profile-card" aria-labelledby="preferences-link-title">
            <h2 id="preferences-link-title">Preferencias de búsqueda</h2>
            <p>Configura los criterios que utilizará el explorador.</p>
            <button type="button" className="btn btn--red" onClick={() => setPreferencesOpen(true)}>
              Editar preferencias
            </button>
          </section>
        )}

        <section className="profile-card" aria-labelledby="password-title">
          <h2 id="password-title">Cambiar contraseña</h2>
          <form onSubmit={handlePasswordSubmit} noValidate>
            {passwordMessage && <div className="profile-message" role="status">{passwordMessage}</div>}
            <FormField id="current-password" label="Contraseña actual"
              error={passwordErrors.current_password}>
              <input id="current-password" className={`form-field__input ${passwordErrors.current_password ? 'form-field__input--error' : ''}`}
                type={visiblePasswords.current ? 'text' : 'password'} value={passwords.currentPassword}
                onChange={(event) => setPasswords({ ...passwords, currentPassword: event.target.value })}
                autoComplete="current-password" disabled={loggingOut} aria-invalid={!!passwordErrors.current_password} />
              <button type="button" className="password-visibility" aria-label={visiblePasswords.current ? 'Ocultar contraseña actual' : 'Mostrar contraseña actual'}
                onClick={() => setVisiblePasswords({ ...visiblePasswords, current: !visiblePasswords.current })}
                disabled={loggingOut} aria-pressed={visiblePasswords.current}>
                {visiblePasswords.current ? 'Ocultar' : 'Mostrar'}
              </button>
            </FormField>
            <FormField id="new-password" label="Nueva contraseña" error={passwordErrors.new_password}>
              <input id="new-password" className={`form-field__input ${passwordErrors.new_password ? 'form-field__input--error' : ''}`}
                type={visiblePasswords.new ? 'text' : 'password'} value={passwords.newPassword}
                onChange={(event) => setPasswords({ ...passwords, newPassword: event.target.value })}
                autoComplete="new-password" disabled={loggingOut} aria-invalid={!!passwordErrors.new_password} />
              <button type="button" className="password-visibility" aria-label={visiblePasswords.new ? 'Ocultar nueva contraseña' : 'Mostrar nueva contraseña'}
                onClick={() => setVisiblePasswords({ ...visiblePasswords, new: !visiblePasswords.new })}
                disabled={loggingOut} aria-pressed={visiblePasswords.new}>
                {visiblePasswords.new ? 'Ocultar' : 'Mostrar'}
              </button>
            </FormField>
            <FormField id="password-confirmation" label="Confirmar nueva contraseña" error={passwordErrors.confirmation}>
              <input id="password-confirmation" className={`form-field__input ${passwordErrors.confirmation ? 'form-field__input--error' : ''}`}
                type={visiblePasswords.confirmation ? 'text' : 'password'} value={passwords.confirmation}
                onChange={(event) => setPasswords({ ...passwords, confirmation: event.target.value })}
                autoComplete="new-password" disabled={loggingOut} aria-invalid={!!passwordErrors.confirmation} />
              <button type="button" className="password-visibility" aria-label={visiblePasswords.confirmation ? 'Ocultar confirmación' : 'Mostrar confirmación'}
                onClick={() => setVisiblePasswords({ ...visiblePasswords, confirmation: !visiblePasswords.confirmation })}
                disabled={loggingOut} aria-pressed={visiblePasswords.confirmation}>
                {visiblePasswords.confirmation ? 'Ocultar' : 'Mostrar'}
              </button>
            </FormField>
            <button type="submit" className="btn btn--dark" disabled={savingPassword || savingProfile || loggingOut}>
              {savingPassword ? 'Actualizando…' : 'Cambiar contraseña'}
            </button>
          </form>
        </section>
      </div>
      {preferencesOpen && (
        <div className="preferences-modal" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setPreferencesOpen(false)
        }}>
          <SearchPreferencesForm inModal onCancel={() => setPreferencesOpen(false)}
            onSaved={() => setPreferencesOpen(false)} onReset={() => {}} />
        </div>
      )}
    </main>
  )
}
