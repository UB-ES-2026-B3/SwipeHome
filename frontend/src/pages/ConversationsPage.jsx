import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { getConversations } from '../api/conversations'
import { DashboardHeader } from '../components/DashboardHeader'
import { RefreshButton } from '../components/RefreshButton'
import { useAuth } from '../hooks/useAuth'
import { useVisiblePolling } from '../hooks/useVisiblePolling'

const conversationDate = new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'short' })

function formattedDate(value) {
  const date = value && new Date(value)
  return date && !Number.isNaN(date.getTime()) ? conversationDate.format(date) : ''
}

export function ConversationsPage() {
  const { user, expireSession } = useAuth()
  const [items, setItems] = useState([])
  const [nextCursor, setNextCursor] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const request = useRef(null)
  const cursorToLoad = useRef(null)

  const load = useCallback((cursor = null, quiet = false) => {
    if (request.current) return
    cursorToLoad.current = cursor
    const controller = new AbortController()
    request.current = controller
    getConversations(cursor, controller.signal)
      .then(async ({ ok, status, data }) => {
        if (controller.signal.aborted) return
        if (status === 401) {
          await expireSession()
          return
        }
        if (!ok || !Array.isArray(data?.items)) {
          setError('No se pudieron cargar tus conversaciones.')
          return
        }
        setItems((current) => {
          const byId = new Map((cursor || quiet ? current : []).map((item) => [item.id, item]))
          data.items.forEach((item) => byId.set(item.id, item))
          return [...byId.values()].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
        })
        setNextCursor(data.next_cursor ?? null)
        setError('')
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('No hay conexión con el servidor.')
      })
      .finally(() => {
        if (request.current === controller) {
          request.current = null
          setLoading(false)
        }
      })
  }, [expireSession])

  useEffect(() => {
    load()
    return () => {
      request.current?.abort()
      request.current = null
    }
  }, [load])

  useVisiblePolling(() => load(null, true))

  function retry() {
    setLoading(true)
    setError('')
    load(cursorToLoad.current)
  }

  const homePath = user?.role === 'SELLER' ? '/vendedor/inicio' : '/comprador/inicio'

  return (
    <main className="home-page">
      <DashboardHeader />
      <div className="home-page__content conversations">
        <Link className="btn btn--ghost uniform-action dashboard-back-link" to={homePath}>
          <span aria-hidden="true">&larr;</span> Volver al inicio
        </Link>
        <div className="conversations__heading">
          <h1 className="home-page__title">Mensajes</h1>
          <RefreshButton label="Actualizar mensajes" disabled={loading} onClick={retry} />
        </div>
        {items.length > 0 && (
          <ul className="conversations__list" role="list">
            {items.map((conversation) => {
              const lastMessage = conversation.last_message
              const date = formattedDate(lastMessage?.created_at || conversation.updated_at)
              return (
                <li key={conversation.id}>
                  <Link
                    className="conversation-card"
                    to={`/conversaciones/${encodeURIComponent(conversation.id)}`}
                    aria-label={`Abrir conversación con ${conversation.other_user?.name || 'Usuario no disponible'} sobre ${conversation.inmueble?.title || 'Vivienda no disponible'}`}
                  >
                    <span className="conversation-card__details">
                      <strong>{conversation.other_user?.name || 'Usuario no disponible'}</strong>
                      <span>{conversation.inmueble?.title || 'Vivienda no disponible'}</span>
                      <span className="conversation-card__preview">
                        {lastMessage?.content || 'Sin mensajes todavía'}
                      </span>
                    </span>
                    {date && <time dateTime={lastMessage?.created_at || conversation.updated_at}>{date}</time>}
                  </Link>
                </li>
              )
            })}
          </ul>
        )}
        {loading && <p className="property-explorer__message" role="status">Cargando conversaciones…</p>}
        {error && (
          <div className="property-explorer__message property-explorer__message--error">
            <p role="alert">{error}</p>
            <button type="button" className="btn btn--ghost" onClick={retry}>Reintentar</button>
          </div>
        )}
        {!loading && !error && !items.length && (
          <p className="property-explorer__message">Todavía no tienes conversaciones.</p>
        )}
        {nextCursor && !loading && !error && (
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => {
              setLoading(true)
              load(nextCursor)
            }}
          >
            Cargar más
          </button>
        )}
      </div>
    </main>
  )
}
