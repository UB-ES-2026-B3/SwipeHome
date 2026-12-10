import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import {
  getConversation,
  getConversationMessages,
  sendConversationMessage,
} from '../api/conversations'
import { createProposalRequestId } from '../api/proposalRequests'
import { DashboardHeader } from '../components/DashboardHeader'
import { PresentationProfileButton } from '../components/PresentationProfileButton'
import { useAuth } from '../hooks/useAuth'

const messageDate = new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'short' })
const MESSAGE_LIMIT = 50

function messageError(data, fallback) {
  return data?.error?.message || data?.error || fallback
}

function mergeMessages(current, incoming) {
  const byId = new Map(current.map((message) => [message.id, message]))
  incoming.forEach((message) => byId.set(message.id, message))
  return [...byId.values()].sort((a, b) => a.sequence - b.sequence)
}

export function ConversationPage() {
  const { conversationId } = useParams()
  const { user, expireSession } = useAuth()
  const [conversation, setConversation] = useState(null)
  const [messages, setMessages] = useState([])
  const [content, setContent] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [olderError, setOlderError] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')
  const [nextBefore, setNextBefore] = useState(null)
  const [pendingSend, setPendingSend] = useState(null)
  const [sendError, setSendError] = useState('')
  const [refreshVersion, setRefreshVersion] = useState(0)
  const messageList = useRef(null)
  const receivedSequence = useRef(0)
  const pollRequest = useRef(false)
  const olderRequest = useRef(null)
  const sendRequest = useRef(null)
  const scrollToBottom = useRef(false)
  const scrollAdjustment = useRef(null)
  const activeSend = useRef(false)

  const loadInitial = useCallback(async (signal) => {
    try {
      const detail = await getConversation(conversationId, signal)
      if (signal.aborted) return
      if (detail.status === 401) {
        await expireSession()
        return
      }
      if (!detail.ok || !detail.data?.id) {
        setError(detail.status === 404
          ? 'No se encontró esta conversación o no tienes acceso.'
          : 'No se pudo cargar la conversación.')
        return
      }
      setConversation(detail.data)

      const page = await getConversationMessages(conversationId, { limit: MESSAGE_LIMIT, signal })
      if (signal.aborted) return
      if (page.status === 401) {
        await expireSession()
        return
      }
      if (!page.ok || !Array.isArray(page.data?.items)) {
        setError('No se pudieron cargar los mensajes.')
        return
      }
      setMessages(page.data.items)
      receivedSequence.current = page.data.items.reduce(
        (latest, message) => Math.max(latest, message.sequence),
        0,
      )
      setNextBefore(page.data.next_before ?? null)
      scrollToBottom.current = true
    } catch {
      if (!signal.aborted) setError('No hay conexión con el servidor.')
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }, [conversationId, expireSession])

  useEffect(() => {
    const controller = new AbortController()
    queueMicrotask(() => loadInitial(controller.signal))
    return () => controller.abort()
  }, [loadInitial, refreshVersion])

  useEffect(() => () => {
    olderRequest.current?.abort()
    sendRequest.current?.abort()
  }, [conversationId])

  const pollMessages = useCallback(async (signal) => {
    if (pollRequest.current || document.visibilityState !== 'visible') return
    pollRequest.current = true
    const container = messageList.current
    const wasAtBottom = !container || container.scrollHeight - container.scrollTop - container.clientHeight < 80
    try {
      let after = receivedSequence.current
      let result
      const incoming = []
      do {
        result = await getConversationMessages(conversationId, {
          after,
          limit: MESSAGE_LIMIT,
          signal,
        })
        if (signal.aborted) return
        if (result.status === 401) {
          await expireSession()
          return
        }
        if (!result.ok || !Array.isArray(result.data?.items)) {
          setPollError('No se pudieron actualizar los mensajes.')
          return
        }
        incoming.push(...result.data.items)
        if (result.data.items.length) {
          after = result.data.items.reduce((latest, message) => Math.max(latest, message.sequence), after)
        }
      } while (result.data.next_after != null)

      if (incoming.length) {
        receivedSequence.current = after
        setMessages((current) => mergeMessages(current, incoming))
        scrollToBottom.current = wasAtBottom
      }
      setPollError('')
    } catch {
      if (!signal.aborted) setPollError('No hay conexión para actualizar los mensajes.')
    } finally {
      pollRequest.current = false
    }
  }, [conversationId, expireSession])

  useEffect(() => {
    if (!conversation || loading) return undefined
    const controller = new AbortController()
    const poll = () => {
      if (document.visibilityState === 'visible') pollMessages(controller.signal)
    }
    const interval = window.setInterval(poll, 5000)
    document.addEventListener('visibilitychange', poll)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', poll)
      controller.abort()
    }
  }, [conversation, loading, pollMessages])

  useLayoutEffect(() => {
    const container = messageList.current
    if (!container) return
    if (scrollAdjustment.current) {
      const { scrollHeight, scrollTop } = scrollAdjustment.current
      container.scrollTop = scrollTop + container.scrollHeight - scrollHeight
      scrollAdjustment.current = null
    } else if (scrollToBottom.current) {
      container.scrollTop = container.scrollHeight
      scrollToBottom.current = false
    }
  }, [messages])

  async function loadOlder() {
    if (loadingOlder || nextBefore == null) return
    setLoadingOlder(true)
    setOlderError('')
    const controller = new AbortController()
    olderRequest.current = controller
    const container = messageList.current
    if (container) scrollAdjustment.current = { scrollHeight: container.scrollHeight, scrollTop: container.scrollTop }
    try {
      const { ok, status, data } = await getConversationMessages(conversationId, {
        before: nextBefore,
        limit: MESSAGE_LIMIT,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      if (status === 401) {
        await expireSession()
        return
      }
      if (!ok || !Array.isArray(data?.items)) {
        scrollAdjustment.current = null
        setOlderError('No se pudieron cargar los mensajes anteriores.')
        return
      }
      setMessages((current) => mergeMessages(current, data.items))
      setNextBefore(data.next_before ?? null)
      setOlderError('')
    } catch {
      if (!controller.signal.aborted) {
        scrollAdjustment.current = null
        setOlderError('No hay conexión con el servidor.')
      }
    } finally {
      if (olderRequest.current === controller) {
        olderRequest.current = null
        if (!controller.signal.aborted) setLoadingOlder(false)
      }
    }
  }

  async function submitMessage(event, retry = false) {
    event?.preventDefault()
    if (activeSend.current) return
    const clientMessageId = retry ? null : createProposalRequestId()
    const request = retry ? pendingSend : {
      client_message_id: clientMessageId,
      content,
      local_id: `pending-${clientMessageId}`,
    }
    if (!request || !request.content.trim() || Array.from(request.content).length > 2000) return
    activeSend.current = true
    setSending(true)
    setSendError('')
    setPendingSend(request)
    const controller = new AbortController()
    sendRequest.current = controller
    const optimisticMessage = {
      id: request.local_id,
      client_message_id: request.client_message_id,
      conversation_id: conversationId,
      sequence: Number.MAX_SAFE_INTEGER,
      sender: { id: user?.uid, name: user?.name, role: user?.role },
      content: request.content,
      created_at: new Date().toISOString(),
      pending: true,
    }
    setMessages((current) => mergeMessages(
      current.filter((message) => message.id !== request.local_id),
      [optimisticMessage],
    ))
    scrollToBottom.current = true

    try {
      const { ok, status, data } = await sendConversationMessage(conversationId, {
        client_message_id: request.client_message_id,
        content: request.content,
      }, controller.signal)
      if (controller.signal.aborted) return
      if (status === 401) {
        await expireSession()
        return
      }
      if (!ok || !data?.id) {
        if (status === 400) {
          setSendError(messageError(data, 'El mensaje no es válido.'))
          setMessages((current) => current.filter((message) => message.id !== request.local_id))
          setPendingSend(null)
        } else {
          setSendError(messageError(data, 'No se pudo enviar el mensaje. Puedes reintentarlo.'))
          setMessages((current) => current.map((message) => (
            message.id === request.local_id ? { ...message, pending: false, failed: true } : message
          )))
        }
        return
      }
      setMessages((current) => mergeMessages(
        current.filter((message) => message.id !== request.local_id),
        [data],
      ))
      setPendingSend(null)
      setSendError('')
      setContent((current) => current === request.content ? '' : current)
    } catch {
      if (!controller.signal.aborted) {
        setSendError('No hay conexión con el servidor. Puedes reintentarlo.')
        setMessages((current) => current.map((message) => (
          message.id === request.local_id ? { ...message, pending: false, failed: true } : message
        )))
      }
    } finally {
      if (sendRequest.current === controller) {
        sendRequest.current = null
        activeSend.current = false
        if (!controller.signal.aborted) setSending(false)
      }
    }
  }

  const contentLength = Array.from(content).length
  const validContent = content.trim().length > 0 && contentLength <= 2000
  return (
    <main className="home-page">
      <DashboardHeader />
      <div className="home-page__content conversation">
        <Link className="btn btn--ghost uniform-action dashboard-back-link" to="/conversaciones">
          <span aria-hidden="true">&larr;</span> Volver a mensajes
        </Link>
        {conversation && (
          <header className="conversation__header">
            <div>
              <h1>{conversation.other_user?.name || 'Usuario no disponible'}</h1>
              <p>{conversation.inmueble?.title || 'Vivienda no disponible'}</p>
            </div>
            <PresentationProfileButton uid={conversation.other_user?.id}
              name={conversation.other_user?.name || 'la otra persona'} />
          </header>
        )}
        {error && (
          <div className="property-explorer__message property-explorer__message--error">
            <p role="alert">{error}</p>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => {
                setLoading(true)
                setError('')
                setRefreshVersion((v) => v + 1)
              }}
            >
              Reintentar
            </button>
          </div>
        )}
        {loading && <p className="property-explorer__message" role="status">Cargando conversación…</p>}
        {!loading && conversation && !error && (
          <>
            <section className="conversation__history" aria-label="Historial de mensajes" ref={messageList}>
              {nextBefore != null && (
                <>
                  <button type="button" className="btn btn--ghost" disabled={loadingOlder} onClick={loadOlder}>
                    {loadingOlder ? 'Cargando…' : 'Cargar mensajes anteriores'}
                  </button>
                  {olderError && (
                    <p className="conversation__poll-error" role="alert">
                      {olderError}
                      {' '}
                      <button type="button" className="btn btn--ghost" disabled={loadingOlder} onClick={loadOlder}>Reintentar</button>
                    </p>
                  )}
                </>
              )}
              {messages.length === 0 && <p className="conversation__empty">Sin mensajes todavía</p>}
              <ol className="conversation__messages" aria-live="polite" aria-relevant="additions text">
                {messages.map((message) => {
                  const mine = message.sender?.id === user?.uid
                  const date = message.created_at && new Date(message.created_at)
                  const time = date && !Number.isNaN(date.getTime()) ? messageDate.format(date) : ''
                  return (
                    <li
                      className={`conversation__message${mine ? ' conversation__message--mine' : ''}${message.failed ? ' conversation__message--failed' : ''}`}
                      key={message.id}
                    >
                      <p>{message.content}</p>
                      <span>
                        {time}
                        {message.pending && ' · Enviando…'}
                        {message.failed && ' · No enviado'}
                        {!message.pending && !message.failed && ' · Confirmado'}
                      </span>
                    </li>
                  )
                })}
              </ol>
            </section>
            {pollError && <p className="conversation__poll-error" role="status">{pollError}</p>}
            <form className="conversation__composer" onSubmit={submitMessage}>
              <label htmlFor="conversation-content">Mensaje</label>
              <textarea
                id="conversation-content"
                value={content}
                rows={3}
                onChange={(event) => setContent(event.target.value)}
                placeholder="Escribe un mensaje…"
              />
              <div className="conversation__composer-footer">
                <span>{contentLength}/2000</span>
                <button type="submit" className="btn btn--dark" disabled={sending || !validContent}>
                  {sending ? 'Enviando…' : 'Enviar'}
                </button>
              </div>
              {sendError && (
                <div className="conversation__send-error">
                  <p role="alert">{sendError}</p>
                  {pendingSend && (
                    <button type="button" className="btn btn--ghost" disabled={sending} onClick={(event) => submitMessage(event, true)}>
                      Reintentar envío
                    </button>
                  )}
                </div>
              )}
            </form>
          </>
        )}
      </div>
    </main>
  )
}
