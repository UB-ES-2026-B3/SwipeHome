import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import { apiUrl } from '../src/api/baseUrl.js'

const source = readFileSync(new URL('../src/api/presentation.js', import.meta.url), 'utf8')
  .replace(/^import .* from '..\/firebase'$/m, '')
  .replace(/^import .* from '.\/baseUrl'$/m, '')
  .replace(/^export /gm, '')

function harness({ user, response = { ok: true, status: 200, data: {} }, networkFailure = false } = {}) {
  const calls = []
  const auth = { currentUser: user ?? { getIdToken: async () => 'firebase-id-token' } }
  const context = vm.createContext({
    auth,
    apiUrl,
    FormData,
    fetch: async (path, options) => {
      calls.push([path, options])
      if (networkFailure) throw new Error('offline')
      return {
        ok: response.ok,
        status: response.status,
        json: async () => response.data,
        blob: async () => response.data,
      }
    },
  })
  vm.runInContext(
    source + '\nthis.api = { getOwnPresentation, updatePresentationBio, uploadPresentationPhoto, deletePresentationPhoto, getPresentation, getPresentationPhoto };',
    context,
  )
  return { api: context.api, calls, auth }
}

test('uses authenticated JSON requests for own and related profiles', async () => {
  const { api, calls } = harness()
  await api.getOwnPresentation()
  await api.updatePresentationBio('Una presentación')
  await api.getPresentation('user/34')

  assert.deepEqual(calls.map(([path]) => path), [
    '/api/profile/me',
    '/api/profile/me',
    '/api/users/user%2F34/profile',
  ])
  assert.deepEqual(calls.map(([, options]) => options.method || 'GET'), ['GET', 'PATCH', 'GET'])
  assert.equal(calls[1][1].headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[1][1].body), { bio: 'Una presentación' })
  assert.equal(calls[0][1].headers.Authorization, 'Bearer firebase-id-token')
  assert.equal(calls[2][1].cache, 'no-store')
})

test('uploads multipart without a JSON content type and fetches protected image bytes', async () => {
  const image = new Blob(['image-bytes'], { type: 'image/png' })
  const { api, calls } = harness({ response: { ok: true, status: 200, data: image } })
  const photo = new Blob(['upload'], { type: 'image/png' })

  await api.uploadPresentationPhoto(photo)
  const result = await api.getPresentationPhoto('user-34')
  await api.deletePresentationPhoto()

  assert.equal(calls[0][0], '/api/profile/me/photo')
  assert.equal(calls[0][1].method, 'PUT')
  assert.equal(calls[0][1].headers['Content-Type'], undefined)
  assert.equal(calls[0][1].body.get('photo').type, photo.type)
  assert.equal(await calls[0][1].body.get('photo').text(), await photo.text())
  assert.equal(result.data, image)
  assert.equal(calls[1][0], '/api/users/user-34/profile/photo')
  assert.equal(calls[1][1].headers.Authorization, 'Bearer firebase-id-token')
  assert.equal(calls[2][1].method, 'DELETE')
})

test('returns unauthorized for missing sessions and preserves network failures', async () => {
  const anonymous = harness({ user: null })
  anonymous.auth.currentUser = null
  assert.equal((await anonymous.api.getOwnPresentation()).status, 401)

  const expired = harness()
  expired.auth.currentUser.getIdToken = async () => { throw { code: 'auth/user-token-expired' } }
  assert.equal((await expired.api.getPresentation('user-34')).status, 401)

  const offline = harness({ networkFailure: true })
  await assert.rejects(offline.api.getOwnPresentation(), /offline/)
})
