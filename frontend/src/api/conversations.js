import { auth } from '../firebase'
import { apiUrl } from './baseUrl'

const SESSION_GONE = new Set([
  'auth/user-token-expired',
  'auth/invalid-user-token',
  'auth/user-disabled',
  'auth/user-not-found',
])

async function authenticatedRequest(path, options = {}) {
  const user = auth.currentUser
  if (!user) return { ok: false, status: 401, data: { error: 'Necesitas iniciar sesión.' } }

  let token
  try {
    token = await user.getIdToken()
  } catch (error) {
    if (SESSION_GONE.has(error?.code)) {
      return { ok: false, status: 401, data: { error: 'Necesitas iniciar sesión.' } }
    }
    throw error
  }

  const response = await fetch(apiUrl(path), {
    ...options,
    headers: { ...options.headers, Authorization: `Bearer ${token}` },
    cache: 'no-store',
  })
  let data
  try {
    data = await response.json()
  } catch {
    data = null
  }
  return { ok: response.ok, status: response.status, data }
}

export function openConversation(matchId, signal) {
  return authenticatedRequest(`/api/matches/${encodeURIComponent(matchId)}/conversacion`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
    signal,
  })
}

export function getConversations(cursor = null, signal) {
  const query = new URLSearchParams({ limit: '20' })
  if (cursor) query.set('cursor', cursor)
  return authenticatedRequest(`/api/conversaciones?${query}`, { method: 'GET', signal })
}

export function getConversation(conversationId, signal) {
  return authenticatedRequest(`/api/conversaciones/${encodeURIComponent(conversationId)}`, {
    method: 'GET',
    signal,
  })
}

export function getConversationMessages(conversationId, options = {}) {
  const query = new URLSearchParams({ limit: String(options.limit ?? 50) })
  if (options.before != null) query.set('before', String(options.before))
  if (options.after != null) query.set('after', String(options.after))
  return authenticatedRequest(
    `/api/conversaciones/${encodeURIComponent(conversationId)}/mensajes?${query}`,
    { method: 'GET', signal: options.signal },
  )
}

export function sendConversationMessage(conversationId, message, signal) {
  return authenticatedRequest(`/api/conversaciones/${encodeURIComponent(conversationId)}/mensajes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(message),
    signal,
  })
}
