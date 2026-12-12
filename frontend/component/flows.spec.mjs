import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import react from '@vitejs/plugin-react'
import { createServer } from 'vite'
import { startChromium, waitFor } from '../e2e/chromium.mjs'

const mocks = new Map([
  ['../api/conversations', fileURLToPath(new URL('./api.mock.mjs', import.meta.url))],
  ['../api/properties', fileURLToPath(new URL('./api.mock.mjs', import.meta.url))],
  ['../api/auth', fileURLToPath(new URL('./api.mock.mjs', import.meta.url))],
  ['../api/notifications', fileURLToPath(new URL('./api.mock.mjs', import.meta.url))],
  ['../hooks/useAuth', fileURLToPath(new URL('./auth.mock.mjs', import.meta.url))],
])
let browser, server, origin
const success = (data, hold) => ({ status: 200, data, hold })
const error = (status, text, hold) => ({ status, data: { error: text }, hold })
const page = (items, cursor = null) => ({ items, next_cursor: cursor })
const stamp = '2026-11-08T00:00:00Z'
const home = {
  id: 'home', title: 'Piso de prueba', street: 'Calle Mayor 1', city: 'Barcelona', postal_code: '08001',
  description: 'Descripción del inmueble', price: '950.50', surface: '65.50', bedrooms: 2, bathrooms: 1,
  people: 3, shared_accommodation: false, availability: 'ACTIVE', photos: [], created_at: stamp,
}
const candidate = (id, name) => ({ id, status: 'CONFIRMED', buyer: { id, name }, seller: { id: 'seller', name: 'Vendedora' }, listing: home, confirmed_at: stamp, created_at: stamp })
const proposal = (status) => ({ id: 'proposal', created_at: stamp, status, listing: home, seller: { name: 'Vendedora' } })
const defaults = Object.fromEntries([
  'min_price', 'max_price', 'min_area', 'max_area', 'bedrooms', 'min_bathrooms',
  'people_offered', 'is_shared', 'city', 'postal_code',
].map((field) => [field, null]))

before(async () => {
  server = await createServer({
    configFile: false, envFile: false, logLevel: 'error',
    cacheDir: process.env.SWIPEHOME_QA_VITE_CACHE && join(process.env.SWIPEHOME_QA_VITE_CACHE, 'components'),
    server: { host: '127.0.0.1', port: 0, hmr: false },
    plugins: [react(), {
      name: 'swipehome-component-dependencies',
      enforce: 'pre',
      resolveId(source) { return mocks.get(source) },
    }],
  })
  await server.listen()
  origin = `http://127.0.0.1:${server.httpServer.address().port}`
  browser = await startChromium(process.env.SWIPEHOME_E2E_CHROME)
})

after(async () => {
  try { await browser?.close() } finally { await server?.close() }
})

function component(name, view, options, assertions) {
  test(name, { timeout: 45000 }, async () => {
    const tab = await browser.tab()
    try {
      await tab.navigate(origin + '/component/index.html')
      await waitFor(() => tab.evaluate(() => Boolean(window.qa)), 'React listo para montar')
      await tab.evaluate((componentName, settings) => window.qa.mount(componentName, settings), view, options)
      await assertions(tab)
      assert.deepEqual(await tab.evaluate(() => window.qa.unexpected), [])
      if (process.env.SWIPEHOME_QA_DEBUG === '1') await browser.capture(name)
    } catch (failure) {
      await browser.capture(name + '-failed')
      throw failure
    }
  })
}

const calls = (tab, name) => tab.evaluate((method) =>
  window.qa.calls.filter((record) => record.name === method).map((record) => record.args), name)
const release = (tab, key) => tab.evaluate((name) => window.qa.release(name), key)
const disabled = (tab, selector) => tab.evaluate((query) => document.querySelector(query).disabled, selector)
const hasButton = (tab, title) => tab.evaluate((label) =>
  [...document.querySelectorAll('button')].some((button) => button.innerText.trim() === label), title)

component('US 10.1 estados, paginación y gestión de inmuebles', 'SellerPropertiesPage', {
  path: '/vendedor/inmuebles',
  role: 'SELLER',
  replies: {
    getMyProperties: [
      success({ items: [
        ...Array.from({ length: 7 }, (_, index) => ({
          ...home, id: `home-${index}`, title: `Piso ${index}`, version: 3,
          photos: ['https://example.com/cover.jpg'], can_edit: true, can_pause: true, can_withdraw: true,
        })),
        { ...home, id: 'paused', title: 'Piso pausado', availability: 'PAUSED', version: 4, has_pending_proposal: true },
        { ...home, id: 'closed', title: 'Piso cerrado', availability: 'CLOSED', closure_reason: 'RENTED' },
      ] }, 'properties'),
      success({ items: [{ ...home, id: 'home-0', title: 'Piso 0', availability: 'PAUSED', version: 4, can_reactivate: true, can_edit: true, can_withdraw: true }] }),
    ],
    changePropertyAvailability: [success({ id: 'home-0', availability: 'PAUSED', version: 4 })],
  },
}, async (tab) => {
  await tab.text('Cargando inmuebles')
  await waitFor(async () => (await calls(tab, 'getMyProperties')).length > 0, 'consulta de inmuebles iniciada')
  await release(tab, 'properties')
  await tab.text('Piso 0')
  assert.equal(await tab.evaluate(() => document.querySelector('.seller-properties__card img').getAttribute('src')), 'https://example.com/cover.jpg')
  await tab.text('Página 1 de 2')
  await tab.click('Siguiente')
  await tab.text('Piso cerrado')
  await tab.text('Alquiler acordado')
  await tab.text('la gestión está bloqueada')
  assert.equal(await tab.evaluate(() => [...document.querySelectorAll('.seller-properties__card')]
    .find((card) => card.innerText.includes('Piso pausado')).querySelectorAll('button:disabled').length), 4)
  await tab.evaluate(() => {
    const select = document.querySelector('select')
    select.value = 'CLOSED'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await tab.text('Piso cerrado')
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Piso pausado')), false)
  await tab.evaluate(() => {
    const select = document.querySelector('select')
    select.value = 'ACTIVE'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await tab.text('Piso 0')
  await tab.click('Pausar')
  await tab.text('No hay inmuebles con este estado.')
  assert.deepEqual(await calls(tab, 'changePropertyAvailability'), [['home-0', 'pausar', 3]])
})

component('US 10.1 error, reintento y lista vacía', 'SellerPropertiesPage', {
  path: '/vendedor/inmuebles',
  role: 'SELLER',
  replies: { getMyProperties: [error(503, 'Servicio no disponible.'), success({ items: [] })] },
}, async (tab) => {
  await tab.text('Servicio no disponible.')
  await tab.click('Reintentar')
  await tab.text('Todavía no tienes inmuebles publicados.')
  assert.equal(await tab.evaluate(() => document.querySelector('a[href="/publicar"]').textContent), 'Publicar inmueble')
})

component('US 10.1 reactivación y retirada', 'SellerPropertiesPage', {
  path: '/vendedor/inmuebles',
  role: 'SELLER',
  replies: {
    getMyProperties: [
      success({ items: [{ ...home, availability: 'PAUSED', version: 2, can_edit: true, can_reactivate: true, can_withdraw: true }] }),
      success({ items: [{ ...home, version: 3, can_edit: true, can_pause: true, can_withdraw: true }] }),
      success({ items: [{ ...home, availability: 'CLOSED', closure_reason: 'WITHDRAWN', version: 4 }] }),
    ],
    changePropertyAvailability: [success({ id: 'home', availability: 'ACTIVE', version: 3 }), success({ id: 'home', availability: 'CLOSED', version: 4 })],
  },
}, async (tab) => {
  await tab.text('Estado: Pausado')
  await tab.click('Reactivar')
  await tab.text('Estado: Activo')
  await tab.click('Retirar')
  await tab.text('Retirado por el propietario')
  assert.match((await tab.evaluate(() => window.qa.confirmations))[0], /Piso de prueba/)
  assert.match((await tab.evaluate(() => window.qa.confirmations))[0], /historial/)
  assert.deepEqual(await calls(tab, 'changePropertyAvailability'), [
    ['home', 'reactivar', 2], ['home', 'retirar', 3],
  ])
})

component('US 10.2 edición conserva cambios, orden y errores', 'PropertyEdit', {
  path: '/vendedor/inmuebles/home/editar',
  role: 'SELLER',
  replies: {
    getPropertyForEditing: [
      success({ ...home, photos: ['https://example.com/one.jpg', 'https://example.com/two.jpg'], version: 3, can_edit: true }),
      success({ ...home, title: 'Versión en servidor', photos: ['https://example.com/current.jpg'], version: 4, can_edit: true }),
    ],
    savePropertyEdit: [error(409, 'El anuncio ha cambiado.'), success({ id: 'home', version: 4 })],
  },
}, async (tab) => {
  await tab.text('Editar inmueble')
  assert.equal(await tab.evaluate(() => document.querySelector('#property-city').value), 'Barcelona')
  assert.equal(await tab.evaluate(() => document.querySelector('#property-shared_accommodation').value), 'No')
  await tab.fill('#property-title', 'Piso reformado')
  await tab.evaluate(() => {
    const input = document.querySelector('#property-photos-input')
    const files = new DataTransfer()
    files.items.add(new File([new Uint8Array([0xff, 0xd8, 0xff, 0x00])], 'new.jpg', { type: 'image/jpeg' }))
    input.files = files.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await tab.text('Fotografía 3 · Nueva')
  await tab.click('Mover fotografía 3 hacia delante')
  await tab.click('Mover fotografía 2 hacia delante')
  await tab.click('Retirar fotografía 3')
  await tab.click('Guardar cambios')
  await tab.text('El inmueble ha cambiado')
  await tab.click('Consultar versión actual')
  await tab.text('Versión en servidor')
  await tab.text('Versión actual: 4')
  assert.equal(await tab.evaluate(() => document.querySelector('#property-title').value), 'Piso reformado')
  assert.deepEqual(await tab.evaluate(() => {
    const [, values, photos, version] = window.qa.calls.find((call) => call.name === 'savePropertyEdit').args
    return { title: values.title, photos: photos.map((photo) => photo.file ? photo.file.name : photo.preview), version }
  }), { title: 'Piso reformado', photos: ['new.jpg', 'https://example.com/one.jpg'], version: 3 })
  assert.equal((await calls(tab, 'savePropertyEdit')).length, 1)
  await tab.click('Guardar cambios')
  await tab.text('Cambios guardados')
  await tab.click('Volver a mis inmuebles')
  await tab.text('Lista de inmuebles')
})

component('US 10.3 operación en curso, error y actualización', 'SellerPropertiesPage', {
  path: '/vendedor/inmuebles',
  role: 'SELLER',
  replies: {
    getMyProperties: [
      success({ items: [{ ...home, version: 2, can_pause: true, can_withdraw: true, can_edit: true }] }),
      success({ items: [{ ...home, availability: 'PAUSED', version: 3, can_reactivate: true, can_edit: true }] }),
    ],
    changePropertyAvailability: [error(409, 'Conflicto.', 'pause')],
  },
}, async (tab) => {
  await tab.text('Estado: Activo')
  await tab.evaluate(() => {
    const buttons = [...document.querySelectorAll('button')]
    const pause = buttons.find((button) => button.textContent === 'Pausar')
    pause.click()
    pause.click()
  })
  await waitFor(async () => (await calls(tab, 'changePropertyAvailability')).length === 1, 'pausa iniciada')
  assert.equal(await disabled(tab, '.seller-properties__card button'), true)
  await release(tab, 'pause')
  await tab.text('El anuncio ha cambiado')
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Inmueble pausado.')), false)
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Estado: Activo')), true)
  await tab.click('Actualizar lista')
  await tab.text('Estado: Pausado')
  assert.deepEqual(await calls(tab, 'changePropertyAvailability'), [['home', 'pausar', 2]])
})

component('US 10.3 una respuesta incoherente no confirma la pausa', 'SellerPropertiesPage', {
  path: '/vendedor/inmuebles',
  role: 'SELLER',
  replies: {
    getMyProperties: [success({ items: [{ ...home, version: 2, can_pause: true }] })],
    changePropertyAvailability: [success({ id: 'home', availability: 'ACTIVE', version: 3 })],
  },
}, async (tab) => {
  await tab.text('Estado: Activo')
  await tab.click('Pausar')
  await tab.text('El servidor no confirmó el resultado de la operación.')
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Inmueble pausado.')), false)
  assert.equal((await calls(tab, 'getMyProperties')).length, 1)
})

component('US 10.3 operación confirmada con fallo al recargar', 'SellerPropertiesPage', {
  path: '/vendedor/inmuebles',
  role: 'SELLER',
  replies: {
    getMyProperties: [
      success({ items: [{ ...home, version: 2, can_pause: true }] }),
      error(503, 'No se pudo actualizar la lista.'),
      success({ items: [{ ...home, availability: 'PAUSED', version: 3, can_reactivate: true }] }),
    ],
    changePropertyAvailability: [success({ id: 'home', availability: 'PAUSED', version: 3 })],
  },
}, async (tab) => {
  await tab.text('Estado: Activo')
  await tab.click('Pausar')
  await tab.text('La operación fue confirmada, pero no se pudo actualizar la lista.')
  await tab.text('No se pudo actualizar la lista.')
  await tab.click('Reintentar')
  await tab.text('Estado: Pausado')
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('no se pudo actualizar la lista')), false)
})

component('US 10.3 guardado sin confirmación conserva el borrador', 'PropertyEdit', {
  path: '/vendedor/inmuebles/home/editar',
  role: 'SELLER',
  replies: {
    getPropertyForEditing: [success({ ...home, photos: ['https://example.com/one.jpg'], version: 5, can_edit: true })],
    savePropertyEdit: [success({ id: 'home', version: 5 })],
  },
}, async (tab) => {
  await tab.text('Editar inmueble')
  await tab.fill('#property-title', 'Cambio local')
  await tab.click('Guardar cambios')
  await tab.text('El servidor no confirmó el guardado.')
  assert.equal(await tab.evaluate(() => document.querySelector('#property-title').value), 'Cambio local')
  assert.equal(await hasButton(tab, 'Consultar versión actual'), true)
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Cambios guardados')), false)
})

component('US 10.3 guardado bloquea cambios y no duplica envíos', 'PropertyEdit', {
  path: '/vendedor/inmuebles/home/editar',
  role: 'SELLER',
  replies: {
    getPropertyForEditing: [success({ ...home, photos: ['https://example.com/one.jpg'], version: 5, can_edit: true })],
    savePropertyEdit: [error(503, 'Error al guardar.', 'save')],
  },
}, async (tab) => {
  await tab.text('Editar inmueble')
  await tab.fill('#property-title', 'Cambio local')
  await tab.evaluate(() => {
    const form = document.querySelector('form')
    form.requestSubmit()
    form.requestSubmit()
  })
  await waitFor(async () => (await calls(tab, 'savePropertyEdit')).length === 1, 'guardado iniciado')
  assert.equal(await disabled(tab, '#property-title'), true)
  await release(tab, 'save')
  await tab.text('Error al guardar.')
  assert.equal(await tab.evaluate(() => document.querySelector('#property-title').value), 'Cambio local')
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Cambios guardados')), false)
})

component('US 10.2 cancelar y validar fotografías sin guardar', 'PropertyEdit', {
  path: '/vendedor/inmuebles/home/editar',
  role: 'SELLER',
  replies: { getPropertyForEditing: [success({ ...home, photos: ['https://example.com/one.jpg'], version: 1, can_edit: true })] },
}, async (tab) => {
  await tab.text('Editar inmueble')
  await tab.evaluate(() => {
    const input = document.querySelector('#property-photos-input')
    const files = new DataTransfer()
    files.items.add(new File([new Uint8Array([0xff, 0xd8, 0xff])], 'new.jpg', { type: 'image/jpeg' }))
    input.files = files.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await tab.text('Fotografía 2 · Nueva')
  await tab.click('Descartar nueva fotografía 2')
  assert.equal(await tab.evaluate(() => document.querySelectorAll('.property-photos__item').length), 1)
  await tab.click('Retirar fotografía 1')
  await tab.click('Guardar cambios')
  await tab.text('Añade al menos una fotografía válida.')
  assert.equal((await calls(tab, 'savePropertyEdit')).length, 0)
  await tab.click('Cancelar')
  await tab.text('Lista de inmuebles')
  assert.equal((await calls(tab, 'savePropertyEdit')).length, 0)
})

component('US 10.2 anuncio cerrado no se puede editar', 'PropertyEdit', {
  path: '/vendedor/inmuebles/home/editar',
  role: 'SELLER',
  replies: { getPropertyForEditing: [success({ ...home, availability: 'CLOSED', can_edit: false })] },
}, async (tab) => {
  await tab.text('Este inmueble no se puede editar')
  assert.equal(await tab.evaluate(() => Boolean(document.querySelector('form'))), false)
})

component('US 10.2 bloqueo por propuesta o cierre', 'PropertyEdit', {
  path: '/vendedor/inmuebles/home/editar',
  role: 'SELLER',
  replies: { getPropertyForEditing: [success({ ...home, can_edit: false, has_pending_proposal: true })] },
}, async (tab) => {
  await tab.text('Este inmueble no se puede editar')
  assert.equal(await tab.evaluate(() => Boolean(document.querySelector('form'))), false)
})

component('US 5.8 interés pendiente y confirmación incoherente reintentable', 'BuyerHome', {
  replies: {
    exploreProperties: [success(page([home, { ...home, id: 'home-two', title: 'Segundo piso' }]))],
    decideProperty: [
      success({ decision: { listing_id: 'ajena', value: 'LIKE', seller_decision: 'PENDING' }, match: null }, 'interest'),
      success({ decision: { listing_id: 'home', value: 'LIKE' }, match: { id: 'pending', listing_id: 'home', status: 'PENDING' } }),
      success({ decision: { listing_id: 'home-two', value: 'PASS' }, match: null }),
    ],
  },
}, async (tab) => {
  await tab.text(home.title)
  await tab.evaluate(() => {
    const control = document.querySelector('button[aria-label="Me interesa"]')
    control.click()
    control.click()
  })
  assert.deepEqual(await calls(tab, 'decideProperty'), [['home', 'LIKE']])
  assert.equal(await disabled(tab, 'button[aria-label="Me interesa"]'), true)
  await release(tab, 'interest')
  await tab.text('El servidor no confirmó la decisión.')
  await tab.keyboardClick('Reintentar')
  await tab.text('Segundo piso')
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Interés enviado')), false)
  await tab.evaluate(() => document.querySelector('button[aria-label="No me interesa"]').click())
  await tab.text('No hay más viviendas por explorar.')
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Interés enviado')), false)
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Vivienda descartada. Tu decisión se ha guardado.')), false)
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('¡Match confirmado!')), false)
})

component('US 5.9 candidaturas paginadas y conflicto con actualización fallida', 'SellerMatchesPage', {
  path: '/vendedor/matches',
  role: 'SELLER',
  replies: {
    getActiveProperties: Array.from({ length: 2 }, () => success({ properties: [home] })),
    getConfirmedMatches: Array.from({ length: 4 }, () => success(page([]))),
    getProposals: Array.from({ length: 2 }, () => success(page([]))),
    getPendingCandidates: [
      success(page([{ ...candidate('first', 'Ana'), status: 'PENDING' }], 'next'), 'load'),
      success(page([{ ...candidate('second', 'Bea'), status: 'PENDING' }])),
      error(503, 'No se pudo actualizar la lista.'),
      success(page([])),
    ],
    decideCandidate: [error(409, 'Candidatura resuelta.')],
  },
}, async (tab) => {
  await tab.text('Cargando pendientes…')
  await release(tab, 'load')
  await tab.text('Ana')
  assert.equal(await tab.evaluate(() => (
    [...document.querySelectorAll('nav.dashboard-header__navigation a')]
      .some((link) => link.textContent.trim() === 'Candidatos y matches')
  )), false)
  assert.equal(await tab.evaluate(() => document.querySelector('#seller-panel-pending').innerText.includes('Pendientes')), true)
  assert.equal(await tab.evaluate(() => document.querySelector('#seller-panel-pending').innerText.includes('Piso de prueba')), false)
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Sin propuesta de selección.')), false)
  await tab.click('Cargar más')
  await tab.text('Bea')
  await tab.text('Ana')
  assert.deepEqual(await calls(tab, 'getPendingCandidates'), [[null, {}, 'home'], ['next', {}, 'home']])
  await tab.click('No me interesa: Bea, Piso de prueba')
  await tab.text('No se pudo actualizar la lista.')
  const claimedRefresh = await tab.evaluate(() => document.body.innerText.includes('Hemos actualizado las listas.'))
  await tab.click('Reintentar', '#seller-panel-pending')
  await tab.text('No tienes candidaturas pendientes.')
  assert.deepEqual(await calls(tab, 'decideCandidate'), [['second', 'PASS']])
  assert.equal(claimedRefresh, false, 'No se debe anunciar una actualización que respondió 503')
})

component('US 5.9 matches privados de comprador con paginación y disponibilidad', 'BuyerMatchesPage', {
  path: '/comprador/matches',
  replies: { getConfirmedMatches: [
    success(page([candidate('first', 'Ana')], 'cursor')),
    success(page([{ ...candidate('second', 'Bea'), listing: { ...home, title: 'Piso cerrado', availability: 'CLOSED' } }])),
  ] },
}, async (tab) => {
  await tab.text(home.title)
  assert.equal(await tab.evaluate(() => (
    [...document.querySelectorAll('nav.dashboard-header__navigation a')]
      .some((link) => link.textContent.trim() === 'Mis matches')
  )), false)
  assert.equal(await hasButton(tab, 'Proponer selección'), false)
  await tab.keyboardClick('Cargar más')
  await tab.text('Piso cerrado')
  await tab.text('Anuncio cerrado')
  await tab.text(home.title)
  assert.deepEqual(await calls(tab, 'getConfirmedMatches'), [[null, {}], ['cursor', {}]])
})

component('US 8.6 validación accesible y restablecimiento fallido conservan los filtros', 'SearchPreferencesForm', {
  replies: {
    getSearchPreferences: [success({ ...defaults, max_price: '650.00' })],
    getFilterOptions: [success({ cities: [] })],
    getExplorationAlerts: [success({ enabled: false, activated_at: null })],
    resetSearchPreferences: [error(503, 'Error temporal al restablecer.')],
    saveSearchPreferences: [
      success({ ...defaults, max_price: '700.00' }, 'save'),
      success({ ...defaults, max_price: '700.00' }, 'duplicate'),
    ],
  },
}, async (tab) => {
  await tab.fill('#pref-min-price', '800')
  await tab.click('Aplicar filtros')
  await tab.text('Debe ser mayor o igual al precio mínimo.')
  const describedBy = await tab.evaluate(() => document.querySelector('#pref-max-price').getAttribute('aria-describedby'))
  assert.equal(await tab.evaluate(() => document.getElementById('pref-max-price-error').getAttribute('role')), 'alert')
  assert.equal((await calls(tab, 'saveSearchPreferences')).length, 0)
  await tab.click('Cancelar')
  await tab.click('Restablecer filtros')
  await tab.text('Error temporal al restablecer.')
  assert.equal(await tab.evaluate(() => Number(document.querySelector('#pref-max-price').value)), 650)
  await tab.fill('#pref-max-price', '700')
  await tab.evaluate(() => {
    document.querySelector('form').requestSubmit()
    document.querySelector('form').requestSubmit()
  })
  await tab.text('Aplicar filtros')
  assert.equal(await disabled(tab, 'button[type=submit]'), true)
  const requests = await calls(tab, 'saveSearchPreferences')
  await release(tab, 'save')
  if (requests.length > 1) await release(tab, 'duplicate')
  await tab.text('Preferencias aplicadas.')
  assert.deepEqual({ describedBy, requests }, {
    describedBy: 'pref-max-price-error',
    requests: [[{ ...defaults, max_price: '700' }]],
  })
})

component('US 8.6 integración de filtros con el explorador durante guardado y refresco', 'BuyerHome', {
  replies: {
    exploreProperties: [
      success(page([home])),
      success(page([{ ...home, id: 'filtered', title: 'Piso filtrado' }]), 'refresh'),
    ],
    getSearchPreferences: [success(defaults)],
    getFilterOptions: [success({ cities: [] })],
    getExplorationAlerts: [success({ enabled: false, activated_at: null })],
    saveSearchPreferences: [success({ ...defaults, max_price: '600.00' }, 'save')],
  },
}, async (tab) => {
  await tab.text(home.title)
  await tab.click('Filtros')
  await tab.fill('#pref-max-price', '600')
  await tab.click('Aplicar filtros')
  await tab.text('Aplicar filtros')
  assert.equal(await disabled(tab, 'button[type=submit]'), true)
  await release(tab, 'save')
  await tab.text('Cargando viviendas…')
  await release(tab, 'refresh')
  await tab.text('Piso filtrado')
  assert.deepEqual(await calls(tab, 'decideProperty'), [])
  assert.equal(await disabled(tab, 'button[aria-label="Me interesa"]'), false)
})

component('US 13.1 avisos en filtros se guardan por separado y evitan envíos repetidos', 'BuyerHome', {
  replies: {
    exploreProperties: [success(page([home]))],
    getSearchPreferences: [success({ ...defaults, min_price: '0.00' })],
    getFilterOptions: [success({ cities: [] })],
    getExplorationAlerts: [success({ enabled: false, activated_at: null })],
    setExplorationAlerts: [success({ enabled: true, activated_at: stamp }, 'alert-save')],
  },
}, async (tab) => {
  await tab.text(home.title)
  await tab.click('Filtros')
  await tab.text('Sin filtros restrictivos recibirás avisos de nuevas viviendas sin restricciones.')
  await waitFor(async () => await tab.evaluate(() => Boolean(document.querySelector('.preferences-alerts input'))), 'avisos cargados')
  await tab.fill('#pref-max-price', '600')
  await tab.evaluate(() => document.querySelector('.preferences-alerts input').click())
  await waitFor(async () => (await calls(tab, 'setExplorationAlerts')).length === 1, 'guardado de avisos')
  assert.equal(await disabled(tab, '.preferences-alerts input'), true)
  assert.equal(await tab.evaluate(() => document.querySelector('.preferences-alerts input').checked), false)
  await tab.evaluate(() => document.querySelector('.preferences-alerts input').click())
  assert.deepEqual(await calls(tab, 'setExplorationAlerts'), [[true]])
  assert.deepEqual(await calls(tab, 'saveSearchPreferences'), [])
  await release(tab, 'alert-save')
  await tab.text('Avisos activados.')
  assert.equal(await tab.evaluate(() => document.querySelector('.preferences-alerts input').checked), true)
  assert.equal(await tab.evaluate(() => document.querySelector('#pref-max-price').value), '600')
})

component('US 13.1 perfil refleja servidor y conserva avisos y filtros si falla el guardado', 'ProfilePage', {
  path: '/mi-perfil',
  role: 'BUYER',
  replies: {
    getSearchPreferences: [success({ ...defaults, max_price: '650.00' })],
    getFilterOptions: [success({ cities: [] })],
    getExplorationAlerts: [success({ enabled: true, activated_at: stamp })],
    setExplorationAlerts: [
      error(503, 'No se pudieron guardar los avisos.'),
      success({ enabled: false, activated_at: null }),
    ],
  },
}, async (tab) => {
  await tab.click('Editar preferencias')
  await waitFor(async () => await tab.evaluate(() => Boolean(document.querySelector('.preferences-alerts input'))), 'avisos cargados')
  assert.equal(await tab.evaluate(() => document.querySelector('.preferences-alerts input').checked), true)
  assert.equal(await tab.evaluate(() => document.body.textContent.includes('sin restricciones')), false)
  await tab.evaluate(() => document.querySelector('.preferences-alerts input').click())
  await tab.text('No se pudieron guardar los avisos.')
  assert.equal(await tab.evaluate(() => document.querySelector('.preferences-alerts input').checked), true)
  assert.equal(await tab.evaluate(() => document.querySelector('#pref-max-price').value), '650.00')
  await tab.evaluate(() => document.querySelector('.preferences-alerts input').click())
  await tab.text('Avisos desactivados.')
  assert.equal(await tab.evaluate(() => document.querySelector('.preferences-alerts input').checked), false)
  assert.deepEqual(await calls(tab, 'setExplorationAlerts'), [[false], [false]])
  assert.deepEqual(await calls(tab, 'resetSearchPreferences'), [])
  assert.deepEqual(await calls(tab, 'saveSearchPreferences'), [])
})

component('US 13.1 reintenta la carga de avisos', 'SearchPreferencesForm', {
  replies: {
    getSearchPreferences: [success(defaults)],
    getFilterOptions: [success({ cities: [] })],
    getExplorationAlerts: [error(503, 'No se pudieron cargar los avisos.'), success({ enabled: true, activated_at: stamp })],
  },
}, async (tab) => {
  await tab.text('No se pudieron cargar los avisos.')
  await tab.click('Reintentar', 'body')
  await waitFor(async () => await tab.evaluate(() => Boolean(document.querySelector('.preferences-alerts input'))), 'avisos recargados')
  assert.equal(await tab.evaluate(() => document.querySelector('.preferences-alerts input').checked), true)
})

component('US 13.1 vendedores no tienen acceso a avisos desde su perfil', 'ProfilePage', {
  path: '/mi-perfil',
  role: 'SELLER',
  replies: {},
}, async (tab) => {
  await tab.text('Datos de la cuenta')
  assert.equal(await hasButton(tab, 'Editar preferencias'), false)
  assert.deepEqual(await calls(tab, 'getExplorationAlerts'), [])
})

component('US 13.2 abre el aviso con datos actuales y continúa sin repetir la vivienda', 'NotificationJourney', {
  path: '/notificaciones',
  replies: {
    getNotifications: [success(page([
      { id: 'notice-1', type: 'PROPERTY_MATCH', message: 'Nueva vivienda: título antiguo.', created_at: stamp, data: { inmueble_id: 'home' } },
      { id: 'notice-2', type: 'MESSAGE', message: 'Mensaje anterior', created_at: stamp },
    ]))],
    getExplorerProperty: [success({ ...home, title: 'Título actual', photos: ['https://example.com/1.jpg', 'https://example.com/2.jpg'] }, 'detail')],
    exploreProperties: [success(page([home], 'next')), success(page([{ ...home, id: 'next-home', title: 'Otra vivienda' }]))],
  },
}, async (tab) => {
  await tab.text('Nueva vivienda: título antiguo.')
  await tab.text('Mensaje anterior')
  assert.equal(await tab.evaluate(() => document.querySelector('time').dateTime), stamp)
  await tab.click('Ver vivienda')
  await tab.text('Cargando viviendas…')
  assert.deepEqual(await calls(tab, 'decideProperty'), [])
  assert.deepEqual(await calls(tab, 'exploreProperties'), [])
  await release(tab, 'detail')
  await tab.text('Título actual')
  await tab.text('Descripción del inmueble')
  assert.equal(await tab.evaluate(() => document.querySelector('.property-card__gallery img').getAttribute('src')), 'https://example.com/1.jpg')
  await tab.click('Fotografía siguiente')
  assert.equal(await tab.evaluate(() => document.querySelector('.property-card__gallery img').getAttribute('src')), 'https://example.com/2.jpg')
  assert.deepEqual(await calls(tab, 'getExplorerProperty'), [['home', {}]])
  assert.deepEqual(await calls(tab, 'decideProperty'), [])
  await tab.click('Continuar explorando')
  await tab.text('Otra vivienda')
  assert.deepEqual(await calls(tab, 'exploreProperties'), [[null], ['next']])
  assert.deepEqual(await calls(tab, 'decideProperty'), [])
})

component('US 13.2 una decisión sobre el aviso usa los controles normales', 'BuyerHome', {
  path: '/comprador/inicio?aviso=home',
  replies: {
    getExplorerProperty: [success(home)],
    decideProperty: [success({ decision: { listing_id: 'home', value: 'PASS' }, match: null })],
    exploreProperties: [success(page([home, { ...home, id: 'other', title: 'Siguiente vivienda' }]))],
  },
}, async (tab) => {
  await tab.text(home.title)
  assert.deepEqual(await calls(tab, 'decideProperty'), [])
  await tab.click('No me interesa')
  await tab.text('Siguiente vivienda')
  assert.deepEqual(await calls(tab, 'decideProperty'), [['home', 'PASS']])
})

component('US 13.2 aviso no disponible permite continuar explorando', 'BuyerHome', {
  path: '/comprador/inicio?aviso=home',
  replies: {
    getExplorerProperty: [error(404, { code: 'PROPERTY_NOT_AVAILABLE_IN_EXPLORER', message: 'No disponible' })],
    exploreProperties: [success(page([{ ...home, id: 'other', title: 'Otra vivienda' }]))],
  },
}, async (tab) => {
  await tab.text('Esta vivienda ya no está disponible en tu explorador.')
  assert.deepEqual(await calls(tab, 'decideProperty'), [])
  await tab.click('Continuar explorando')
  await tab.text('Otra vivienda')
})

component('US 13.2 permite reintentar un error al consultar la vivienda', 'BuyerHome', {
  path: '/comprador/inicio?aviso=home',
  replies: {
    getExplorerProperty: [error(503, 'Error temporal.'), success(home)],
  },
}, async (tab) => {
  await tab.text('Error temporal.')
  await tab.click('Reintentar')
  await tab.text(home.title)
  assert.deepEqual(await calls(tab, 'decideProperty'), [])
  assert.equal((await calls(tab, 'getExplorerProperty')).length, 2)
})

component('US 13.2 descarta respuestas antiguas tras cambiar filtros', 'BuyerHome', {
  path: '/comprador/inicio?aviso=home',
  replies: {
    getExplorerProperty: [
      success({ ...home, title: 'Vivienda antigua' }, 'old-detail'),
      success({ ...home, title: 'Vivienda actualizada' }),
    ],
    getSearchPreferences: [success(defaults)],
    getFilterOptions: [success({ cities: [] })],
    getExplorationAlerts: [success({ enabled: true, activated_at: stamp })],
    resetSearchPreferences: [success(defaults)],
  },
}, async (tab) => {
  await waitFor(async () => (await calls(tab, 'getExplorerProperty')).length === 1, 'consulta inicial')
  await tab.click('Filtros')
  await tab.click('Restablecer filtros')
  await tab.text('Vivienda actualizada')
  await release(tab, 'old-detail')
  assert.equal(await tab.evaluate(() => document.body.textContent.includes('Vivienda antigua')), false)
  assert.deepEqual(await calls(tab, 'decideProperty'), [])
})

component('US 13.2 caducidad de sesión al consultar el aviso', 'BuyerHome', {
  path: '/comprador/inicio?aviso=home',
  replies: {
    getExplorerProperty: [error(401, 'Sesión caducada.')],
  },
}, async (tab) => {
  await waitFor(async () => (await calls(tab, 'expireSession')).length === 1, 'sesión caducada')
  assert.deepEqual(await calls(tab, 'decideProperty'), [])
  assert.deepEqual(await calls(tab, 'exploreProperties'), [])
})

component('US 9.7 conflicto de exclusividad bloquea todos los matches de la vivienda', 'SellerMatchesPage', {
  role: 'SELLER',
  replies: {
    getActiveProperties: [success({ properties: [home] }), success({ properties: [home] })],
    getPendingCandidates: [success(page([])), success(page([]))],
    getConfirmedMatches: Array.from({ length: 4 }, () => success(page([candidate('first', 'Ana'), candidate('second', 'Bea')]))),
    getProposals: [success(page([])), success(page([{ ...proposal('PENDING'), listing_id: 'home', match_id: 'first' }]))],
    createProposal: [{ ...error(409, 'Ya existe una propuesta pendiente.'), hold: 'send' }],
  },
}, async (tab) => {
  await tab.click('Matches confirmados')
  await tab.click('Proponer selección: Ana, Piso de prueba')
  await tab.text('Enviando propuesta…')
  assert.equal(await disabled(tab, '#seller-panel-confirmed li:nth-child(2) button'), true)
  const [[listingId, buyerId, key]] = await calls(tab, 'createProposal')
  assert.equal(listingId, 'home')
  assert.equal(buyerId, 'first')
  assert.match(key, /^[0-9a-f-]{36}$/)
  await release(tab, 'send')
  await tab.text('La situación de la vivienda ha cambiado.')
  await tab.text('Pendiente')
  assert.equal(await hasButton(tab, 'Proponer selección'), false)
})

component('US 9.8 una propuesta obsoleta queda sin acciones hasta recuperar el estado', 'BuyerProposalsPage', {
  path: '/propuestas/proposal',
  replies: {
    getProposals: [success(page([{ id: 'proposal' }]))],
    getProposal: [success(proposal('PENDING')), error(503, 'Fallo al consultar el estado.'), success(proposal('CANCELLED'))],
    resolveProposal: [{ ...error(409, 'Propuesta resuelta.'), hold: 'decision' }],
  },
}, async (tab) => {
  await tab.text('Pendiente')
  assert.equal(await hasButton(tab, 'Cancelar propuesta'), false)
  await tab.keyboardClick('Aceptar')
  assert.equal(await tab.evaluate(() => [...document.querySelectorAll('.seller-matches__actions button.btn--dark')].every((button) => button.disabled)), true)
  await release(tab, 'decision')
  await tab.text('No se pudo cargar esta propuesta.')
  assert.equal(await tab.evaluate(() => [...document.querySelectorAll('.seller-matches__actions button')].find(button => button.textContent === 'Aceptar').disabled), true)
  await tab.click('Reintentar')
  await tab.text('Cancelada')
  assert.equal(await hasButton(tab, 'Rechazar'), false)
  assert.deepEqual(await calls(tab, 'resolveProposal'), [['proposal', 'aceptar']])
})
