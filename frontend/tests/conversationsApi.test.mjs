import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import { apiUrl } from '../src/api/baseUrl.js'

const source = readFileSync(new URL('../src/api/conversations.js', import.meta.url), 'utf8')
  .replace(/^import .* from '..\/firebase'$/m, '')
  .replace(/^import .* from '.\/baseUrl'$/m, '')
  .replace(/^export /gm, '')

function harness({ user, response = { ok: true, status: 200, data: {} }, networkFailure = false } = {}) {
  const calls = []
  const auth = { currentUser: user ?? { getIdToken: async () => 'firebase-id-token' } }
  const context = vm.createContext({
    auth,
    apiUrl,
    URLSearchParams,
    fetch: async (path, options) => {
      calls.push([path, options])
      if (networkFailure) throw new Error('offline')
      return { ok: response.ok, status: response.status, json: async () => response.data }
    },
  })
  vm.runInContext(
    source + '\nthis.api = { openConversation, getConversations, getConversation, getConversationMessages, sendConversationMessage };',
    context,
  )
  return { api: context.api, calls, auth }
}

test('opens a match conversation and requests private conversation pages', async () => {
  const { api, calls } = harness()
  const { signal } = new AbortController()

  await api.openConversation('match/42', signal)
  await api.getConversations('opaque cursor/with spaces', signal)
  await api.getConversation('conversation/42', signal)

  assert.deepEqual(calls.map(([path]) => path), [
    '/api/matches/match%2F42/conversacion',
    '/api/conversaciones?limit=20&cursor=opaque+cursor%2Fwith+spaces',
    '/api/conversaciones/conversation%2F42',
  ])
  assert.deepEqual(calls.map(([, options]) => options.method), ['POST', 'GET', 'GET'])
  assert.deepEqual(JSON.parse(calls[0][1].body), {})
  assert.equal(calls[0][1].headers.Authorization, 'Bearer firebase-id-token')
  assert.equal(calls[1][1].signal, signal)
  assert.equal(calls[2][1].cache, 'no-store')
})

test('queries message history in either sequence direction and sends the idempotency key', async () => {
  const { api, calls } = harness()
  await api.getConversationMessages('conversation-1')
  await api.getConversationMessages('conversation-1', { before: 51, limit: 50 })
  await api.getConversationMessages('conversation-1', { after: 100, limit: 25 })
  await api.sendConversationMessage('conversation-1', {
    client_message_id: 'c6e1d32a-7873-4cc3-917c-806ecf64ae10',
    content: 'Hola',
  })

  assert.deepEqual(calls.map(([path]) => path), [
    '/api/conversaciones/conversation-1/mensajes?limit=50',
    '/api/conversaciones/conversation-1/mensajes?limit=50&before=51',
    '/api/conversaciones/conversation-1/mensajes?limit=25&after=100',
    '/api/conversaciones/conversation-1/mensajes',
  ])
  assert.deepEqual(JSON.parse(calls[3][1].body), {
    client_message_id: 'c6e1d32a-7873-4cc3-917c-806ecf64ae10',
    content: 'Hola',
  })
})

test('returns authentication and API errors and propagates network failures', async () => {
  const anonymous = harness({ user: null })
  anonymous.auth.currentUser = null
  assert.equal((await anonymous.api.getConversations()).status, 401)

  const rejected = harness({ response: { ok: false, status: 409, data: { error: 'conflict' } } })
  const result = await rejected.api.openConversation('match-1')
  assert.equal(result.ok, false)
  assert.equal(result.status, 409)

  const offline = harness({ networkFailure: true })
  await assert.rejects(offline.api.getConversationMessages('conversation-1'), /offline/)
})
