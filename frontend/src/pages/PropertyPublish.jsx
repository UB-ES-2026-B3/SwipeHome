import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { getPropertyForEditing, publishProperty, savePropertyEdit } from '../api/properties'
import { FormField } from '../components/FormField'
import { DashboardHeader } from '../components/DashboardHeader'
import { PropertyDetails, PropertyGallery, PropertyPrice } from '../components/PropertyDetails'
import {
  validatePhotoContent,
  validatePhotoSelection,
  validatePropertyFields,
} from './propertyForm'

const INITIAL_VALUES = {
  title: '',
  street: '',
  city: '',
  postal_code: '',
  description: '',
  price: '',
  surface: '',
  bedrooms: '',
  bathrooms: '',
  people: '',
  shared_accommodation: '',
}

const FIELDS = [
  ['title', 'Título', 'text'],
  ['street', 'Dirección', 'text'],
  ['city', 'Localidad', 'text'],
  ['postal_code', 'Código postal', 'text'],
  ['description', 'Descripción', 'textarea'],
  ['price', 'Precio mensual (€)', 'number'],
  ['surface', 'Superficie (m²)', 'number'],
  ['bedrooms', 'Dormitorios', 'number'],
  ['bathrooms', 'Baños', 'number'],
  ['people', 'Personas', 'number'],
]

function serverErrorMessage(status) {
  if (status === 401 || status === 403) {
    return 'Tu sesión no tiene permiso para publicar. Inicia sesión de nuevo como vendedor.'
  }
  if (status === 400) {
    return 'El servidor ha rechazado los datos. Revísalos e inténtalo de nuevo.'
  }
  return 'No se pudo publicar el inmueble. Comprueba tu conexión e inténtalo de nuevo.'
}

export function PropertyPublish({ property = null }) {
  const navigate = useNavigate()
  const editing = property !== null
  const [values, setValues] = useState(() => editing
    ? Object.fromEntries(Object.keys(INITIAL_VALUES).map((field) => [
      field,
      field === 'shared_accommodation' ? (property[field] ? 'Sí' : 'No') : String(property[field] ?? ''),
    ]))
    : INITIAL_VALUES)
  const [photos, setPhotos] = useState(() => editing
    ? property.photos.map((preview, index) => ({ id: `existing-${index}`, preview }))
    : [])
  const [photoErrors, setPhotoErrors] = useState([])
  const [processingPhotos, setProcessingPhotos] = useState(false)
  const [fieldErrors, setFieldErrors] = useState({})
  const [submitError, setSubmitError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [currentProperty, setCurrentProperty] = useState(null)
  const [currentError, setCurrentError] = useState('')
  const [loadingCurrent, setLoadingCurrent] = useState(false)
  const loadingCurrentRef = useRef(false)
  const [submitting, setSubmitting] = useState(false)
  const [published, setPublished] = useState(false)
  const submittingRef = useRef(false)
  const processingPhotosRef = useRef(false)
  const photosRef = useRef(photos)

  useEffect(() => {
    photosRef.current = photos
  }, [photos])

  useEffect(
    () => () => photosRef.current.forEach(({ preview, file }) => { if (file) URL.revokeObjectURL(preview) }),
    [],
  )

  function updateField(event) {
    const { name, value } = event.target
    setValues((current) => ({ ...current, [name]: value }))
    setFieldErrors((current) => {
      const next = { ...current }
      delete next[name]
      return next
    })
  }

  async function addPhotos(event) {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (processingPhotosRef.current || files.length === 0) return

    processingPhotosRef.current = true
    setProcessingPhotos(true)
    try {
      const selection = validatePhotoSelection(files, photosRef.current.length)
      const inspected = await Promise.all(
        selection.accepted.map(async (file) => {
          try {
            return (await validatePhotoContent(file))
              ? { file }
              : { file, reason: 'El contenido del archivo no es una imagen JPEG, PNG o WebP válida.' }
          } catch {
            return { file, reason: 'No se pudo leer el contenido de la imagen.' }
          }
        }),
      )
      const accepted = inspected
        .filter(({ reason }) => !reason)
        .map(({ file }) => ({
          id: `${Date.now()}-${Math.random()}`,
          file,
          preview: URL.createObjectURL(file),
        }))
      const contentErrors = inspected
        .filter(({ reason }) => reason)
        .map(({ file, reason }) => ({ name: file.name, reason }))

      setPhotos((current) => [...current, ...accepted])
      setPhotoErrors([...selection.rejected, ...contentErrors])
      setFieldErrors((current) => {
        const next = { ...current }
        delete next.photos
        return next
      })
    } finally {
      processingPhotosRef.current = false
      setProcessingPhotos(false)
    }
  }

  function removePhoto(id) {
    const photo = photos.find((item) => item.id === id)
    if (photo?.file) URL.revokeObjectURL(photo.preview)
    setPhotos((current) => current.filter((item) => item.id !== id))
  }

  function movePhoto(index, delta) {
    setPhotos((current) => {
      const next = [...current]
      const target = index + delta
      if (target < 0 || target >= next.length) return current
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  async function submit(event) {
    event.preventDefault()
    if (submittingRef.current || processingPhotosRef.current || loadingCurrentRef.current) return

    const validationErrors = validatePropertyFields(values)
    if (photos.length === 0) validationErrors.photos = 'Añade al menos una fotografía válida.'
    setFieldErrors(validationErrors)
    setSubmitError('')
    if (Object.keys(validationErrors).length > 0) return

    submittingRef.current = true
    setSubmitting(true)
    try {
      const result = editing
        ? await savePropertyEdit(property.id, values, photos, property.version)
        : await publishProperty(values, photos.map(({ file }) => file))
      if (!result.ok) {
        if (result.data?.errors) setFieldErrors(result.data.errors)
        if (editing && result.status === 409) {
          setConflict(true)
          setCurrentProperty(null)
          setSubmitError('El inmueble ha cambiado o ya no permite editarse. Tus cambios se conservan; consulta la versión actual antes de continuar.')
          return
        }
        setSubmitError(result.data?.error || (result.data?.errors && Object.values(result.data.errors).join(' ')) || (editing
          ? 'No se pudieron guardar los cambios. Revisa los datos e inténtalo de nuevo.'
          : serverErrorMessage(result.status)))
        return
      }
      if (editing && (result.data?.id !== property.id || !Number.isInteger(result.data?.version) ||
          result.data.version <= property.version)) {
        setConflict(true)
        setSubmitError('El servidor no confirmó el guardado. Tus cambios se conservan; consulta el estado antes de reintentar.')
        return
      }
      setPublished(true)
    } catch {
      setSubmitError('No se pudo conectar con el servidor. Tus datos y fotografías se conservan; inténtalo de nuevo.')
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  async function consultCurrent() {
    if (loadingCurrentRef.current || submittingRef.current) return
    loadingCurrentRef.current = true
    setLoadingCurrent(true)
    setCurrentError('')
    try {
      const result = await getPropertyForEditing(property.id)
      if (!result.ok) throw new Error(result.data?.error || 'No se pudo consultar la versión actual.')
      setCurrentProperty(result.data)
    } catch (failure) {
      setCurrentError(failure instanceof TypeError ? 'No hay conexión con el servidor.' : failure.message)
    } finally {
      loadingCurrentRef.current = false
      setLoadingCurrent(false)
    }
  }

  function startAnotherListing() {
    photos.forEach(({ preview }) => URL.revokeObjectURL(preview))
    setPhotos([])
    setValues(INITIAL_VALUES)
    setFieldErrors({})
    setPhotoErrors([])
    setSubmitError('')
    setPublished(false)
  }

  return (
    <main className="property-page">
      <DashboardHeader />
      <header className="property-page__header">
        <button type="button" className="btn btn--ghost uniform-action dashboard-back-link property-page__back"
          disabled={submitting || processingPhotos || loadingCurrent}
          onClick={() => navigate(editing ? '/vendedor/inmuebles' : '/vendedor/inicio')}>
          {editing ? 'Cancelar y volver a mis inmuebles' : 'Volver al inicio'}
        </button>
        <h1 className="property-page__title">{editing ? 'Editar inmueble' : 'Publicar inmueble'}</h1>
        <p className="property-page__subtitle">Completa los datos y añade fotografías del inmueble.</p>
      </header>

      {published ? (
        <section className="property-success" role="status" aria-live="polite">
          <h2>{editing ? 'Cambios guardados' : '¡Inmueble publicado!'}</h2>
          <p>{editing ? 'Los cambios del inmueble se han guardado correctamente.' : 'Tu publicación se ha enviado correctamente.'}</p>
          {!editing && <button type="button" className="register-form__submit" onClick={startAnotherListing}>
            Publicar otro inmueble
          </button>}
          <button type="button" className="btn btn--ghost uniform-action dashboard-back-link"
            onClick={() => navigate(editing ? '/vendedor/inmuebles' : '/vendedor/inicio')}>
            {editing ? 'Volver a mis inmuebles' : 'Volver al inicio'}
          </button>
        </section>
      ) : (
        <form className="property-form" onSubmit={submit} noValidate>
          <section className="property-form__fields" aria-label="Datos del inmueble">
            {FIELDS.map(([name, label, type]) => (
              <FormField
                key={name}
                id={`property-${name}`}
                label={label}
                name={name}
                type={type === 'number' ? 'text' : undefined}
                inputMode={type === 'number' ? 'decimal' : undefined}
                value={values[name]}
                onChange={updateField}
                error={fieldErrors[name]}
                autoComplete="off"
                disabled={submitting || loadingCurrent}
              >
                {type === 'textarea' ? (
                  <textarea
                    id={`property-${name}`}
                    name={name}
                    className={`form-field__input property-form__textarea ${fieldErrors[name] ? 'form-field__input--error' : ''}`}
                    value={values[name]}
                    onChange={updateField}
                    aria-invalid={!!fieldErrors[name]}
                    aria-describedby={fieldErrors[name] ? `property-${name}-error` : undefined}
                    rows="4"
                    disabled={submitting || loadingCurrent}
                  />
                ) : null}
              </FormField>
            ))}

            <FormField
              id="property-shared_accommodation"
              label="Alojamiento compartido"
              error={fieldErrors.shared_accommodation}
            >
              <select
                id="property-shared_accommodation"
                name="shared_accommodation"
                className="form-field__input form-field__select"
                value={values.shared_accommodation}
                onChange={updateField}
                aria-invalid={!!fieldErrors.shared_accommodation}
                disabled={submitting || loadingCurrent}
              >
                <option value="" disabled>Selecciona una opción</option>
                <option value="Sí">Sí</option>
                <option value="No">No</option>
              </select>
            </FormField>
          </section>

          <section className="property-photos" aria-labelledby="property-photos-title">
            <div className="property-photos__heading">
              <h2 id="property-photos-title">Fotografías</h2>
              <p>JPEG, PNG o WebP · máximo 5 MB cada una · hasta 10 fotografías.</p>
            </div>
            <label className="property-photos__picker" htmlFor="property-photos-input">
              Seleccionar fotografías
            </label>
            <input
              id="property-photos-input"
              className="property-photos__input"
              type="file"
              accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
              multiple
              onChange={addPhotos}
              disabled={submitting || processingPhotos || loadingCurrent}
            />
            {processingPhotos && <p role="status">Comprobando fotografías…</p>}
            {fieldErrors.photos && <p className="form-field__error" role="alert">{fieldErrors.photos}</p>}
            {photoErrors.length > 0 && (
              <ul className="property-photos__errors" role="alert" aria-live="polite">
                {photoErrors.map((error, index) => (
                  <li key={`${error.name}-${index}`}><strong>{error.name}:</strong> {error.reason}</li>
                ))}
              </ul>
            )}
            {photos.length > 0 && (
              <ul className="property-photos__grid" aria-label="Fotografías seleccionadas">
                {photos.map((photo, index) => (
                  <li className="property-photos__item" key={photo.id}>
                    <img src={photo.preview} alt={`Vista previa de la fotografía ${index + 1}`} />
                    <button
                      type="button"
                      className="property-photos__remove"
                      onClick={() => removePhoto(photo.id)}
                      disabled={submitting || processingPhotos || loadingCurrent}
                      aria-label={`${photo.file && editing ? 'Descartar nueva' : 'Retirar'} fotografía ${index + 1}`}
                    >
                      {photo.file && editing ? 'Descartar nueva' : 'Retirar'}
                    </button>
                    <span>Fotografía {index + 1}{editing ? (photo.file ? ' · Nueva' : ' · Guardada') : ''}</span>
                    {editing && <div>
                      <button type="button" disabled={index === 0 || submitting || processingPhotos || loadingCurrent}
                        onClick={() => movePhoto(index, -1)} aria-label={`Mover fotografía ${index + 1} hacia delante`}>←</button>
                      <button type="button" disabled={index === photos.length - 1 || submitting || processingPhotos || loadingCurrent}
                        onClick={() => movePhoto(index, 1)} aria-label={`Mover fotografía ${index + 1} hacia atrás`}>→</button>
                    </div>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {submitError && <p className="register-form__server-error" role="alert">{submitError}</p>}
          {conflict && (
            <section aria-label="Versión actual del inmueble">
              <button type="button" className="btn btn--ghost" disabled={submitting || loadingCurrent || processingPhotos}
                onClick={consultCurrent}>{loadingCurrent ? 'Consultando…' : 'Consultar versión actual'}</button>
              {currentError && <p role="alert">{currentError}</p>}
              {currentProperty && (
                <article className="property-card">
                  <PropertyGallery property={currentProperty} />
                  <div className="property-card__body">
                    <h2>{currentProperty.title}</h2>
                    <p>Versión actual: {currentProperty.version}</p>
                    <p>Estado: {({ ACTIVE: 'Activo', PAUSED: 'Pausado', CLOSED: 'Cerrado' })[currentProperty.availability] || currentProperty.availability}</p>
                    {currentProperty.has_pending_proposal && <p>Hay una propuesta pendiente.</p>}
                    <p><PropertyPrice value={currentProperty.price} monthly /></p>
                    <PropertyDetails property={currentProperty} monthly showPrice={false} />
                  </div>
                </article>
              )}
            </section>
          )}
          <button
            type="submit"
            className="register-form__submit"
            disabled={submitting || processingPhotos || loadingCurrent}
          >
            {submitting ? (editing ? 'Guardando…' : 'Publicando…') : processingPhotos ? 'Comprobando fotografías…' : editing ? 'Guardar cambios' : 'Publicar inmueble'}
          </button>
          {editing && <button type="button" className="btn btn--ghost" disabled={submitting || processingPhotos || loadingCurrent}
            onClick={() => navigate('/vendedor/inmuebles')}>Cancelar</button>}
        </form>
      )}
    </main>
  )
}
