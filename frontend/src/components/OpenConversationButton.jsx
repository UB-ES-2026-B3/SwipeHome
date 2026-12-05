import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { openConversation } from '../api/conversations'
import { useAuth } from '../hooks/useAuth'

export function OpenConversationButton({ matchId, otherName }) {
  const navigate = useNavigate()
  const { expireSession } = useAuth()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  async function handleOpen() {
    if (loading) return
    setLoading(true)
    setError('')
    try {
      const { ok, status, data } = await openConversation(matchId)
      if (status === 401) {
        await expireSession()
        return
      }
      if (!ok || !data?.id) {
        setError(status === 409
          ? 'Este match ya no permite abrir una conversación.'
          : 'No se pudo abrir la conversación. Inténtalo de nuevo.')
        return
      }
      navigate(`/conversaciones/${encodeURIComponent(data.id)}`)
    } catch {
      setError('No hay conexión con el servidor. Inténtalo de nuevo.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="conversation-open">
      <button
        type="button"
        className="btn btn--dark"
        disabled={loading}
        onClick={handleOpen}
        aria-label={`Enviar mensaje a ${otherName || 'la otra persona'}`}
      >
        {loading ? 'Abriendo…' : 'Enviar mensaje'}
      </button>
      {error && <p className="conversation-open__error" role="alert">{error}</p>}
    </div>
  )
}
