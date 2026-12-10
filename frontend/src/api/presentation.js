import { auth } from '../firebase'
import { apiUrl } from './baseUrl'

const SESSION_GONE = new Set([
  'auth/user-token-expired',
  'auth/invalid-user-token',
  'auth/user-disabled',
  'auth/user-not-found',
])

async function presentationRequest(path, { method = 'GET', body, signal, responseType = 'json' } = {}) {
  const user = auth.currentUser
  if (!user) return { ok: false, status: 401, data: null }

  let token
  try {
    token = await user.getIdToken()
  } catch (error) {
    if (SESSION_GONE.has(error?.code)) return { ok: false, status: 401, data: null }
    throw error
  }

  const headers = { Authorization: `Bearer ${token}` }
  if (body !== undefined && !(body instanceof FormData)) headers['Content-Type'] = 'application/json'
  const response = await fetch(apiUrl(path), {
    method,
    headers,
    body,
    signal,
    cache: 'no-store',
  })

  let data = null
  if (response.ok && responseType === 'blob') {
    data = await response.blob()
  } else if (response.status !== 204) {
    try {
      data = await response.json()
    } catch {
      data = null
    }
  }
  return { ok: response.ok, status: response.status, data }
}

export function getOwnPresentation(signal) {
  return presentationRequest('/api/profile/me', { signal })
}

export function updatePresentationBio(bio) {
  return presentationRequest('/api/profile/me', {
    method: 'PATCH',
    body: JSON.stringify({ bio }),
  })
}

export function uploadPresentationPhoto(photo) {
  const body = new FormData()
  body.append('photo', photo)
  return presentationRequest('/api/profile/me/photo', { method: 'PUT', body })
}

export function deletePresentationPhoto() {
  return presentationRequest('/api/profile/me/photo', { method: 'DELETE' })
}

export function getPresentation(uid, signal) {
  return presentationRequest(`/api/users/${encodeURIComponent(uid)}/profile`, { signal })
}

export function getPresentationPhoto(uid, signal) {
  return presentationRequest(`/api/users/${encodeURIComponent(uid)}/profile/photo`, {
    signal,
    responseType: 'blob',
  })
}
