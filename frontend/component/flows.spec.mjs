import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import react from '@vitejs/plugin-react'
import { createServer } from 'vite'
import { assertNoOverflow } from '../e2e/browser-app.mjs'
import { startChromium, waitFor } from '../e2e/chromium.mjs'

const mocks = new Map([
  ['../api/conversations', fileURLToPath(new URL('./api.mock.mjs', import.meta.url))],
  ['../api/properties', fileURLToPath(new URL('./api.mock.mjs', import.meta.url))],
  ['../api/notifications', fileURLToPath(new URL('./notifications.mock.mjs', import.meta.url))],
  ['../api/presentation', fileURLToPath(new URL('./api.mock.mjs', import.meta.url))],
  ['../api/auth', fileURLToPath(new URL('./auth.api.mock.mjs', import.meta.url))],
  ['../hooks/useAuth', fileURLToPath(new URL('./auth.mock.mjs', import.meta.url))],
  ['./hooks/useAuth', fileURLToPath(new URL('./auth.mock.mjs', import.meta.url))],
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
const conversation = (id = 'chat-1', lastMessage = null, otherUser = {
  id: 'seller-uid', name: 'Vendedora QA', role: 'SELLER',
}) => ({
  id,
  match_id: `match-${id}`,
  other_user: otherUser,
  inmueble: { id: 'home', title: 'Piso de prueba', status: 'ACTIVE' },
  last_message: lastMessage,
  created_at: stamp,
  updated_at: stamp,
})
const chatMessage = (id, sequence, content, sender = 'seller-uid', role = 'SELLER', chat = 'chat-1') => ({
  id,
  conversation_id: chat,
  sequence,
  sender: { id: sender, name: role === 'BUYER' ? 'Comprador QA' : 'Vendedora QA', role },
  content,
  created_at: stamp,
})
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
    const tab = await browser.tab(options.viewport)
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
    } finally {
      await tab.close()
    }
  })
}

const calls = (tab, name) => tab.evaluate((method) =>
  window.qa.calls.filter((record) => record.name === method).map((record) => record.args), name)
const release = (tab, key) => tab.evaluate((name) => window.qa.release(name), key)
const disabled = (tab, selector) => tab.evaluate((query) => document.querySelector(query).disabled, selector)
const hasButton = (tab, title) => tab.evaluate((label) =>
  [...document.querySelectorAll('button')].some((button) => button.innerText.trim() === label), title)
const selectPhoto = (tab, { mime = 'image/png', name = 'profile.png', size, header = [] }) =>
  tab.evaluate((fileName, contentType, fileSize, signature) => {
    const bytes = new Uint8Array(fileSize ?? signature.length)
    bytes.set(signature)
    const file = new File([bytes], fileName, { type: contentType })
    const transfer = new DataTransfer()
    transfer.items.add(file)
    const input = document.querySelector('#profile-photo')
    input.files = transfer.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, name, mime, size ?? header.length, header)

component('US 10.8 recorrido vendedor-comprador persiste, filtra y comunica estados', 'Journey', {
  path: '/vendedor/inmuebles',
  role: 'SELLER',
  viewport: { width: 390, height: 844, mobile: true },
  replies: {
    getMyProperties: [
      success({ items: [{ ...home, version: 1, photos: [
        'data:image/png;base64,iVBORw0KGgo=',
        'data:image/png;base64,iVBORw0KGgoB',
      ], can_edit: true, can_pause: true, can_withdraw: true }] }),
      success({ items: [{
        ...home, title: 'Piso reformado', city: 'Girona', price: '1100.00', version: 2,
        photos: ['data:image/png;base64,iVBORw0KGgo=', 'blob:added-photo', 'data:image/png;base64,iVBORw0KGgoB'],
        can_edit: true, can_pause: true, can_withdraw: true,
      }] }),
      success({ items: [{
        ...home, title: 'Piso reformado', city: 'Girona', price: '1100.00', availability: 'PAUSED',
        version: 3, photos: ['data:image/png;base64,iVBORw0KGgo='], can_edit: true, can_reactivate: true, can_withdraw: true,
      }] }),
      success({ items: [{
        ...home, title: 'Piso reformado', city: 'Girona', price: '1100.00', availability: 'PAUSED',
        version: 3, can_edit: true, can_reactivate: true, can_withdraw: true,
      }] }),
      success({ items: [{
        ...home, title: 'Piso reformado', city: 'Girona', price: '1100.00', availability: 'ACTIVE',
        version: 4, can_edit: true, can_pause: true, can_withdraw: true,
      }] }),
      success({ items: [{
        ...home, title: 'Piso reformado', city: 'Girona', price: '1100.00', availability: 'ACTIVE',
        version: 4, can_edit: true, can_pause: true, can_withdraw: true,
      }] }),
      success({ items: [{
        ...home, title: 'Piso reformado', city: 'Girona', price: '1100.00', availability: 'CLOSED',
        closure_reason: 'WITHDRAWN', version: 5, can_edit: false,
      }] }),
    ],
    getPropertyForEditing: [success({
      ...home, version: 1, photos: [
        'data:image/png;base64,iVBORw0KGgo=',
        'data:image/png;base64,iVBORw0KGgoB',
      ], can_edit: true,
    })],
    savePropertyEdit: [success({ id: 'home', version: 2 })],
    changePropertyAvailability: [
      success({ id: 'home', availability: 'PAUSED', version: 3 }),
      success({ id: 'home', availability: 'ACTIVE', version: 4 }),
      success({ id: 'home', availability: 'CLOSED', version: 5 }),
    ],
    exploreProperties: [
      success(page([])),
      success(page([{
        ...home, title: 'Piso reformado', city: 'Girona', price: '1100.00',
        photos: ['data:image/png;base64,iVBORw0KGgo='],
      }])),
      success(page([{
        ...home, title: 'Piso reformado', city: 'Girona', price: '1100.00',
        photos: ['data:image/png;base64,iVBORw0KGgo='],
      }])),
      success(page([])),
    ],
    getSearchPreferences: [success(defaults)],
    getFilterOptions: [success({ cities: ['Girona'] })],
    saveSearchPreferences: [success({ ...defaults, city: 'Girona', max_price: '1200.00' })],
    getConfirmedMatches: [success(page([{
      ...candidate('match-home', 'Ana'),
      listing: {
        ...home, title: 'Piso reformado', availability: 'CLOSED', closure_reason: 'WITHDRAWN',
      },
    }]))],
    getNotifications: [success(page([{
      id: 'withdrawal-notice',
      type: 'LISTING_CLOSED',
      message: 'La vivienda ya no está disponible: Retirada por el propietario.',
      created_at: stamp,
      listing: { title: 'Piso reformado' },
    }]))],
  },
}, async (tab) => {
  const desktop = await browser.tab()
  await desktop.navigate(origin + '/component/index.html')
  await waitFor(() => desktop.evaluate(() => Boolean(window.qa)), 'React listo en escritorio')
  await desktop.evaluate((options) => window.qa.mount('Journey', options), {
    path: '/vendedor/inmuebles', role: 'SELLER',
    replies: { getMyProperties: [success({ items: [{ ...home, version: 1, can_edit: true }] })] },
  })
  await desktop.text('Mis inmuebles')
  await assertNoOverflow(desktop, 1280)

  await tab.text('Mis inmuebles')
  await assertNoOverflow(tab, 390)
  await tab.keyboardClick('Editar inmueble')
  await tab.text('Editar inmueble')
  await tab.fill('#property-title', 'Piso reformado')
  await tab.fill('#property-city', 'Girona')
  await tab.fill('#property-price', '1100')
  await tab.evaluate(() => {
    const input = document.querySelector('#property-photos-input')
    const files = new DataTransfer()
    files.items.add(new File([new Uint8Array([0xff, 0xd8, 0xff, 0x00])], 'added.jpg', { type: 'image/jpeg' }))
    input.files = files.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await tab.text('Fotografía 3 · Nueva')
  await tab.click('Mover fotografía 3 hacia delante')
  await assertNoOverflow(tab, 390)
  await tab.click('Guardar cambios')
  await tab.text('Cambios guardados')
  assert.deepEqual(await tab.evaluate(() => {
    const [, values, photos, version] = window.qa.calls.find((call) => call.name === 'savePropertyEdit').args
    return {
      title: values.title,
      city: values.city,
      price: values.price,
      photos: photos.map((photo) => photo.file ? photo.file.name : photo.preview),
      version,
    }
  }), {
    title: 'Piso reformado',
    city: 'Girona',
    price: '1100',
    photos: ['data:image/png;base64,iVBORw0KGgo=', 'added.jpg', 'data:image/png;base64,iVBORw0KGgoB'],
    version: 1,
  })

  await tab.click('Volver a mis inmuebles')
  await tab.text('Piso reformado')
  assert.equal(await tab.evaluate(() => document.querySelector('.seller-properties__card img').getAttribute('src')),
    'data:image/png;base64,iVBORw0KGgo=')
  await tab.keyboardClick('Pausar')
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Estado: Pausado')), true)
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Inmueble pausado.')), false)
  assert.deepEqual(await calls(tab, 'changePropertyAvailability'), [['home', 'pausar', 2]])

  await tab.evaluate(() => window.qa.mount('Journey', {
    path: '/comprador/inicio', role: 'BUYER', uid: 'buyer-unmatched', replies: window.qa.replies,
  }))
  await tab.text('No hay más viviendas por explorar.')

  await tab.evaluate(() => window.qa.mount('Journey', {
    path: '/vendedor/inmuebles', role: 'SELLER', replies: window.qa.replies,
  }))
  await tab.text('Estado: Pausado')
  await tab.click('Reactivar')
  await tab.text('Estado: Activo')
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Inmueble reactivado.')), false)

  await tab.evaluate(() => window.qa.mount('Journey', {
    path: '/comprador/inicio', role: 'BUYER', uid: 'buyer-new', replies: window.qa.replies,
  }))
  await tab.text('Piso reformado')
  await assertNoOverflow(tab, 390)
  await tab.click('Filtros')
  await tab.text('Preferencias de búsqueda')
  await waitFor(() => tab.evaluate(() => Boolean(document.querySelector('#pref-city'))),
    'opciones de ciudad cargadas')
  await tab.evaluate(() => {
    const city = document.querySelector('#pref-city')
    city.value = 'Girona'
    city.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await tab.fill('#pref-max-price', '1200')
  await tab.keyboardClick('Aplicar filtros')
  await tab.text('Piso reformado')
  await waitFor(async () => (await calls(tab, 'exploreProperties')).length === 2, 'explorador actualizado con filtros')
  assert.deepEqual(await calls(tab, 'saveSearchPreferences'), [[{
    city: 'Girona', postal_code: null, min_price: null, max_price: '1200',
    min_area: null, max_area: null, bedrooms: null, min_bathrooms: null,
    people_offered: null, is_shared: null,
  }]])

  await tab.evaluate(() => window.qa.mount('Journey', {
    path: '/comprador/inicio', role: 'BUYER', uid: 'buyer-rated', replies: window.qa.replies,
  }))
  await tab.text('No hay más viviendas por explorar.')

  await tab.evaluate(() => window.qa.mount('Journey', {
    path: '/vendedor/inmuebles', role: 'SELLER', replies: window.qa.replies, confirmResult: false,
  }))
  await tab.text('Piso reformado')
  await tab.click('Retirar')
  assert.equal((await calls(tab, 'changePropertyAvailability')).length, 0)
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Estado: Activo')), true)
  await tab.evaluate(() => { window.qa.confirmResult = true })
  await tab.click('Retirar')
  await tab.text('Estado: Cerrado')
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Inmueble retirado; su historial se conserva.')), false)
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Retirado por el propietario')), true)

  await tab.evaluate(() => window.qa.mount('Journey', {
    path: '/comprador/matches', role: 'BUYER', replies: window.qa.replies,
  }))
  await tab.text('Anuncio cerrado')
  await tab.click('Notificaciones')
  await tab.text('La vivienda ya no está disponible: Retirada por el propietario.')
  await tab.text('Piso reformado')
  await assertNoOverflow(tab, 390)
  assert.equal(await tab.evaluate(() => document.querySelectorAll('.notifications-page__item').length), 1)
  assert.deepEqual(await tab.evaluate(() => window.qa.unexpected), [])
})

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

component('US 10.8 tarjeta antigua no registra interés tras cierre', 'BuyerHome', {
  replies: {
    exploreProperties: [success(page([home])), success(page([]))],
    decideProperty: [error(409, 'El anuncio ya no está disponible.')],
  },
}, async (tab) => {
  await tab.text(home.title)
  await tab.keyboardClick('Me interesa')
  await tab.text('No hay más viviendas por explorar.')
  await tab.text('Esta vivienda ya tenía una decisión. Actualizando el explorador…')
  assert.deepEqual(await calls(tab, 'decideProperty'), [['home', 'LIKE']])
  assert.equal(await tab.evaluate(() => document.querySelector('.buyer-swipe-card')), null)
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('¡Match confirmado!')), false)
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
  await tab.click('Actualizar lista de inmuebles')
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
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Cargando propuestas…')), false)
  assert.equal(await tab.evaluate(() => document.querySelector('#seller-panel-pending h2')), null)
  await release(tab, 'load')
  await tab.text('Ana')
  assert.equal(await tab.evaluate(() => document.querySelector('#seller-tab-confirmed').textContent.trim()), 'Confirmados')
  assert.equal(await tab.evaluate(() => document.querySelectorAll('#seller-panel-pending .seller-matches__actions .icon-heart').length), 1)
  assert.equal(await tab.evaluate(() => [...document.querySelectorAll('#seller-panel-pending .seller-matches__actions button')]
    .some((button) => button.textContent.includes('✕'))), true)
  assert.equal(await tab.evaluate(() => (
    [...document.querySelectorAll('nav.dashboard-header__navigation a')]
      .some((link) => link.textContent.trim() === 'Candidatos y matches')
  )), false)
  assert.equal(await tab.evaluate(() => document.querySelector('#seller-tab-pending').textContent.trim()), 'Pendientes')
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
    getOwnPresentation: [success({ uid: 'fixture', bio: '', photo_url: null })],
    getSearchPreferences: [success({ ...defaults, max_price: '650.00' })],
    getFilterOptions: [success({ cities: [] })],
    getExplorationAlerts: [success({ enabled: true, activated_at: stamp })],
    setExplorationAlerts: [
      error(503, 'No se pudieron guardar los avisos.'),
      success({ enabled: false, activated_at: null }),
    ],
  },
}, async (tab) => {
  await tab.keyboardClick('Editar preferencias')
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

component('US 13.7 restablecer filtros conserva avisos y explica su alcance', 'SearchPreferencesForm', {
  replies: {
    getSearchPreferences: [success({ ...defaults, max_price: '650.00' })],
    getFilterOptions: [success({ cities: [] })],
    getExplorationAlerts: [success({ enabled: true, activated_at: stamp })],
    resetSearchPreferences: [success({})],
  },
}, async (tab) => {
  await tab.text('Solo se evalúan publicaciones posteriores a la activación')
  await waitFor(async () => await tab.evaluate(() => Boolean(document.querySelector('.preferences-alerts input'))), 'avisos cargados')
  assert.equal(await tab.evaluate(() => document.querySelector('.preferences-alerts input').checked), true)
  await tab.keyboardClick('Restablecer filtros')
  await tab.text('Filtros restablecidos.')
  assert.equal(await tab.evaluate(() => document.querySelector('.preferences-alerts input').checked), true)
  assert.equal(await tab.evaluate(() => document.querySelector('#pref-max-price').value), '')
  assert.deepEqual(await calls(tab, 'resetSearchPreferences'), [[]])
  assert.deepEqual(await calls(tab, 'setExplorationAlerts'), [])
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
  replies: { getOwnPresentation: [success({ uid: 'fixture', bio: '', photo_url: null })] },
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
      { id: 'notice-2', type: 'MESSAGE', message: 'Mensaje anterior', created_at: stamp, conversation_id: 'chat-1' },
    ]))],
    getExplorerProperty: [success({ ...home, title: 'Título actual', photos: ['https://example.com/1.jpg', 'https://example.com/2.jpg'] }, 'detail')],
    exploreProperties: [success(page([home], 'next')), success(page([{ ...home, id: 'next-home', title: 'Otra vivienda' }]))],
  },
}, async (tab) => {
  await tab.text('Nueva vivienda: título antiguo.')
  await tab.text('Mensaje anterior')
  assert.equal(await tab.evaluate(() => document.querySelector('[aria-label="Abrir conversación"]').getAttribute('href')), '/conversaciones/chat-1')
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

component('US 13.2 una vivienda del aviso deja de estar disponible al actualizarse', 'BuyerHome', {
  path: '/comprador/inicio?aviso=home',
  replies: {
    getExplorerProperty: [success(home)],
    getExplorerListingDetail: [error(404, 'No disponible')],
    exploreProperties: [success(page([{ ...home, id: 'other', title: 'Otra vivienda' }]))],
  },
}, async (tab) => {
  await tab.text(home.title)
  await tab.text('Esta vivienda ya no está disponible en tu explorador.')
  assert.deepEqual(await calls(tab, 'exploreProperties'), [])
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

component('US 13.5 abrir una vivienda muestra su ficha y el perfil del vendedor', 'App', {
  path: '/comprador/inicio',
  role: 'BUYER',
  replies: {
    exploreProperties: [success(page([{ ...home, seller_id: 'seller-uid', seller_name: 'Vendedora QA' }]))],
    getExplorerListingDetail: [success({ ...home, seller_id: 'seller-uid', seller_name: 'Vendedora QA' })],
    getPresentation: [
      success({ id: 'seller-uid', name: 'Vendedora QA', role: 'SELLER', bio: '<img src=x onerror=alert(1)>', photo_url: null }),
      success({ id: 'seller-uid', name: 'Vendedora QA', role: 'SELLER', bio: '<img src=x onerror=alert(1)>', photo_url: null }),
    ],
  },
}, async (tab) => {
  await waitFor(async () => await tab.evaluate(() => Boolean(document.querySelector('.buyer-swipe-card'))),
    'vivienda cargada en el explorador')
  await tab.evaluate(() => document.querySelector('.buyer-swipe-card').click())
  await tab.text('Calle Mayor 1')
  await waitFor(async () => await tab.evaluate(() => Boolean(document.querySelector('.explorer-listing'))),
    'ficha de la vivienda abierta')
  assert.deepEqual((await calls(tab, 'getExplorerListingDetail')).map(([id]) => id), ['home'])
  assert.equal(await tab.evaluate(() => document.querySelector('.presentation-profile-identity .profile-portrait[aria-hidden="true"]') !== null), true)
  await tab.click('Ver presentación de Vendedora QA')
  await tab.text('<img src=x onerror=alert(1)>')
  assert.equal(await tab.evaluate(() => document.querySelectorAll('.presentation-profile img').length), 0)
  await tab.key('Escape', 27)
  assert.equal(await tab.evaluate(() => document.querySelector('[role="dialog"]') === null), true)
})

component('US 12.6 Comprador recupera su perfil, guarda, cancela y limpia la presentación al salir', 'App', {
  path: '/mi-perfil',
  role: 'BUYER',
  user: { uid: 'buyer-us126', name: 'Comprador QA', email: 'buyer@example.com', role: 'BUYER' },
  viewport: { width: 1280, height: 900 },
  replies: {
    getOwnPresentation: [
      error(503, 'No se pudo cargar la presentación.'),
      success({ uid: 'buyer-us126', bio: 'Presentación inicial', photo_url: null }),
      success({ uid: 'buyer-us126', bio: 'Presentación inicial', photo_url: null }),
    ],
    updatePresentationBio: [
      success({ bio: 'x'.repeat(1000) }),
      error(503, 'No se pudo guardar la presentación.'),
      success({ bio: 'Busco una vivienda para compartir.' }),
    ],
    uploadPresentationPhoto: [success({ photo_url: '/api/profile/buyer-photo' })],
    getPresentationPhoto: [success({ __qaBlob: true }), success({ __qaBlob: true })],
    getSearchPreferences: [success(defaults), success(defaults)],
    getFilterOptions: [success({ cities: [] }), success({ cities: [] })],
  },
}, async (tab) => {
  await tab.text('No se pudo cargar la presentación.')
  await tab.click('Reintentar')
  await waitFor(() => tab.evaluate(() =>
    document.querySelector('#profile-bio')?.value === 'Presentación inicial',
  ), 'perfil propio cargado')

  const maxBio = 'x'.repeat(1000)
  await tab.fill('#profile-bio', maxBio)
  await tab.click('Guardar presentación')
  await tab.text('Presentación guardada correctamente.')
  assert.deepEqual((await calls(tab, 'updatePresentationBio'))[0], [maxBio])

  await tab.fill('#profile-bio', 'x'.repeat(1001))
  await tab.click('Guardar presentación')
  await tab.text('La presentación no puede superar 1000 caracteres.')
  assert.equal((await calls(tab, 'updatePresentationBio')).length, 1)

  await tab.fill('#profile-bio', 'Borrador cancelado')
  await tab.click('Cancelar cambios de presentación')
  assert.equal(await tab.evaluate(() => document.querySelector('#profile-bio').value), maxBio)

  const savedBio = 'Busco una vivienda para compartir.'
  await tab.fill('#profile-bio', savedBio)
  await tab.keyboardClick('Guardar presentación')
  await tab.text('No se pudo guardar la presentación.')
  assert.equal(await tab.evaluate(() => document.querySelector('#profile-bio').value), savedBio)
  await tab.keyboardClick('Guardar presentación')
  await tab.text('Presentación guardada correctamente.')
  assert.deepEqual(await calls(tab, 'updatePresentationBio'), [[maxBio], [savedBio], [savedBio]])

  await selectPhoto(tab, { size: 12, header: [137, 80, 78, 71, 13, 10, 26, 10] })
  await tab.click('Guardar fotografía')
  await tab.text('Fotografía guardada correctamente.')
  assert.equal((await calls(tab, 'uploadPresentationPhoto')).length, 1)

  const previousTimeOrigin = await tab.evaluate(() => performance.timeOrigin)
  await tab.send('Page.reload')
  await waitFor(() => tab.evaluate((old) =>
    performance.timeOrigin !== old && document.querySelector('#profile-bio')?.value === 'Busco una vivienda para compartir.',
  previousTimeOrigin), 'presentación guardada después de recargar')
  assert.equal((await calls(tab, 'getOwnPresentation')).length, 1)
  await waitFor(() => tab.evaluate(() =>
    document.querySelector('.presentation-editor__photo-preview img')?.src.startsWith('blob:'),
  ), 'fotografía propia después de recargar')

  await tab.click('Cerrar sesión')
  await tab.text('Encuentra tu')
  assert.equal(await tab.evaluate(() => document.querySelector('.profile-page') === null), true)
  assert.equal(await tab.evaluate((privateBio) => document.body.innerText.includes(privateBio), savedBio), false)
  assert.equal(await tab.evaluate(() => window.qa.auth.user === null), true)
})

component('US 12.6 Vendedor valida, previsualiza, cancela, sustituye y elimina su fotografía en móvil', 'App', {
  path: '/mi-perfil',
  role: 'SELLER',
  user: { uid: 'seller-us126', name: 'Vendedora QA', email: 'seller@example.com', role: 'SELLER' },
  viewport: { width: 390, height: 844, mobile: true },
  replies: {
    getOwnPresentation: [success({ uid: 'seller-us126', bio: '', photo_url: null })],
    updatePresentationBio: [success({ bio: 'Perfil de vendedora' })],
    uploadPresentationPhoto: [success({ photo_url: '/api/perfil/foto' }), success({ photo_url: '/api/perfil/foto' })],
    getPresentationPhoto: [success({ __qaBlob: true }), success({ __qaBlob: true })],
    deletePresentationPhoto: [success({})],
  },
}, async (tab) => {
  await tab.text('No has añadido una fotografía.')
  await tab.fill('#profile-bio', 'Perfil de vendedora')
  await tab.click('Guardar presentación')
  await tab.text('Presentación guardada correctamente.')

  await selectPhoto(tab, { mime: 'text/plain', name: 'texto.txt', header: [1, 2, 3] })
  await tab.text('Selecciona una imagen JPEG, PNG o WebP válida.')
  assert.equal(await hasButton(tab, 'Guardar fotografía'), false)

  await selectPhoto(tab, { mime: 'image/png', name: 'falsa.png', header: [1, 2, 3, 4] })
  await tab.text('Selecciona una imagen JPEG, PNG o WebP válida.')
  assert.equal(await hasButton(tab, 'Guardar fotografía'), false)

  await selectPhoto(tab, { size: 5 * 1024 * 1024 + 1, header: [137, 80, 78, 71, 13, 10, 26, 10] })
  await tab.text('La fotografía no puede superar 5 MiB.')
  await selectPhoto(tab, { size: 5 * 1024 * 1024, header: [137, 80, 78, 71, 13, 10, 26, 10] })
  await tab.text('Guardar fotografía')
  assert.equal(await tab.evaluate(() => document.querySelector('.presentation-editor__photo-preview img')?.src.startsWith('blob:')), true)
  await tab.click('Cancelar selección')
  assert.equal(await tab.evaluate(() => document.querySelector('.presentation-editor__photo-preview img') === null), true)
  assert.equal((await calls(tab, 'uploadPresentationPhoto')).length, 0)

  await selectPhoto(tab, { size: 12, header: [137, 80, 78, 71, 13, 10, 26, 10] })
  await tab.click('Guardar fotografía')
  await tab.text('Fotografía guardada correctamente.')
  await waitFor(() => tab.evaluate(() =>
    document.querySelector('.presentation-editor__photo-preview img')?.src.startsWith('blob:'),
  ), 'fotografía añadida y mostrada')
  const previousPhotoSrc = await tab.evaluate(() =>
    document.querySelector('.presentation-editor__photo-preview img').src,
  )

  await selectPhoto(tab, { size: 13, header: [137, 80, 78, 71, 13, 10, 26, 10] })
  await tab.click('Guardar fotografía')
  await tab.text('Fotografía guardada correctamente.')
  await waitFor(() => tab.evaluate((previous) => {
    const image = document.querySelector('.presentation-editor__photo-preview img')
    return image?.src.startsWith('blob:') && image.src !== previous
  }, previousPhotoSrc), 'fotografía sustituida y mostrada')
  await tab.click('Eliminar fotografía')
  await tab.text('Fotografía eliminada correctamente.')
  await tab.text('No has añadido una fotografía.')
  assert.equal((await calls(tab, 'uploadPresentationPhoto')).length, 2)
  assert.equal((await calls(tab, 'deletePresentationPhoto')).length, 1)
  await assertNoOverflow(tab, 390)
})

component('US 12.6 comprador consulta presentación vacía desde sus matches', 'App', {
  path: '/comprador/matches',
  role: 'BUYER',
  replies: {
    getConfirmedMatches: [success(page([{
      ...candidate('match-us126', 'Comprador QA'),
      seller: { id: 'seller-uid', name: 'Vendedora QA' },
    }]))],
    getPresentation: [
      error(503, 'No se pudo cargar la presentación.'),
      success({
        id: 'seller-uid', name: 'Vendedora QA', role: 'SELLER', bio: '', photo_url: '/api/profile/photo',
      }),
    ],
    getPresentationPhoto: [success({ __qaBlob: true })],
  },
}, async (tab) => {
  await tab.click('Ver presentación de Vendedora QA')
  await tab.text('No se pudo cargar la presentación.')
  await tab.click('Reintentar', 'body')
  await tab.text('Este usuario todavía no ha añadido una presentación.')
  await tab.text('Vendedora QA')
  await tab.text('Vendedor')
  assert.equal(await tab.evaluate(() => document.querySelector('[role="dialog"]')?.getAttribute('aria-modal')), 'true')
  await waitFor(() => tab.evaluate(() =>
    document.querySelector('.presentation-profile img')?.src.startsWith('blob:'),
  ), 'fotografía privada del perfil relacionado')
  assert.equal((await calls(tab, 'getPresentation')).length, 2)
  assert.deepEqual((await calls(tab, 'getPresentation'))[0][0], 'seller-uid')
})

component('US 12.6 Vendedor consulta a una candidatura desde sus matches', 'App', {
  path: '/vendedor/matches',
  role: 'SELLER',
  replies: {
    getActiveProperties: [success({ properties: [home] })],
    getProposals: [success(page([]))],
    getPendingCandidates: [success(page([{
      ...candidate('buyer-us126', 'Comprador QA'),
      status: 'PENDING',
    }]))],
    getConfirmedMatches: [success(page([])), success(page([]))],
    getPresentation: [success({
      id: 'buyer-us126', name: 'Comprador QA', role: 'BUYER', bio: 'Busca habitación.', photo_url: null,
    })],
  },
}, async (tab) => {
  await tab.click('Ver presentación de Comprador QA')
  await tab.text('Busca habitación.')
  await tab.text('Comprador')
  assert.equal((await calls(tab, 'getPresentation'))[0][0], 'buyer-us126')
})

component('US 12.6 Comprador consulta la presentación de una propuesta', 'App', {
  path: '/comprador/propuestas',
  role: 'BUYER',
  replies: {
    getProposals: [success(page([proposal('PENDING')]))],
    getProposal: [success({
      ...proposal('PENDING'),
      listing: home,
      seller: { id: 'seller-uid', name: 'Vendedora QA', role: 'SELLER' },
    })],
    getPresentation: [success({
      id: 'seller-uid', name: 'Vendedora QA', role: 'SELLER', bio: 'Interesada en el contacto.', photo_url: null,
    })],
  },
}, async (tab) => {
  await tab.click('Ver presentación de Vendedora QA')
  await tab.text('Interesada en el contacto.')
  assert.equal((await calls(tab, 'getPresentation'))[0][0], 'seller-uid')
})

component('US 12.6 conversación permite consultar la presentación del interlocutor', 'App', {
  path: '/conversaciones/chat-us126',
  role: 'BUYER',
  replies: {
    getConversation: [success(conversation('chat-us126'))],
    getConversationMessages: [success(page([])), success(page([]))],
    getPresentation: [success({
      id: 'seller-uid', name: 'Vendedora QA', role: 'SELLER', bio: 'Disponible para conversar.', photo_url: null,
    })],
  },
}, async (tab) => {
  await tab.click('Ver presentación de Vendedora QA')
  await tab.text('Disponible para conversar.')
  await tab.text('Vendedor')
  assert.equal((await calls(tab, 'getPresentation'))[0][0], 'seller-uid')
})

component('US 13.6 las notificaciones nuevas aparecen sin recargar la página', 'App', {
  path: '/notificaciones',
  role: 'BUYER',
  replies: {
    getNotifications: [
      success(page([])),
      success(page([{
        id: 'new-notification', type: 'MESSAGE', message: 'Tienes un mensaje nuevo.', created_at: stamp,
      }])),
    ],
  },
}, async (tab) => {
  await tab.text('Todavía no tienes notificaciones.')
  await tab.text('Tienes un mensaje nuevo.')
  assert.equal((await calls(tab, 'getNotifications')).length, 2)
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
  assert.equal(await tab.evaluate(() => document.querySelector('#seller-panel-confirmed h2')), null)
  await tab.click('Confirmados')
  await tab.click('Proponer selección: Ana, Piso de prueba')
  await tab.text('Enviando propuesta…')
  assert.equal(await disabled(tab, '#seller-panel-confirmed li:nth-child(2) button[aria-label^="Proponer selección"]'), true)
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

component('US 1.1 login valida credenciales y navega al panel del rol', 'App', {
  path: '/login',
  user: null,
  replies: {
    login: [
      error(401, 'Email o contraseña incorrectos.'),
      success({ uid: 'seller', name: 'Vendedora QA', role: 'SELLER' }),
    ],
    getActiveProperties: [success({ properties: [] })],
    getNotifications: [success(page([]))],
  },
}, async (tab) => {
  await tab.keyboardClick('Iniciar sesión')
  await tab.text('Introduce un email válido.')
  await tab.text('La contraseña es obligatoria.')
  assert.equal((await calls(tab, 'login')).length, 0)

  await tab.fill('#email', 'seller@example.com')
  await tab.fill('#password', 'incorrecta')
  await tab.keyboardClick('Iniciar sesión')
  await tab.text('Email o contraseña incorrectos.')

  await tab.fill('#password', 'correcta')
  await tab.keyboardClick('Iniciar sesión')
  await tab.text('Sin inmuebles publicados')
  assert.deepEqual(await calls(tab, 'login'), [
    [{ email: 'seller@example.com', password: 'incorrecta' }],
    [{ email: 'seller@example.com', password: 'correcta' }],
  ])
})

component('US 1.1 registro valida, permite reintentar y respeta el rol', 'App', {
  path: '/registro/vendedor',
  user: null,
  replies: {
    registerUser: [
      error(409, 'El email ya está registrado.'),
      {
        status: 201,
        data: { uid: 'new-seller', name: 'Vendedora QA', email: 'seller@example.com', role: 'SELLER' },
      },
    ],
    getActiveProperties: [success({ properties: [] })],
    getNotifications: [success(page([]))],
  },
}, async (tab) => {
  await tab.click('Crear cuenta', 'form')
  await tab.text('El nombre es obligatorio.')
  await tab.text('El email es obligatorio.')
  assert.equal((await calls(tab, 'registerUser')).length, 0)

  await tab.fill('#name', 'Vendedora QA')
  await tab.fill('#email', 'seller@example.com')
  await tab.fill('#password', 'Test password value 123!')
  await tab.click('Crear cuenta', 'form')
  await tab.text('El email ya está registrado.')

  await tab.fill('#email', ' Seller@Example.com ')
  await tab.click('Crear cuenta', 'form')
  await tab.text('Sin inmuebles publicados')
  assert.deepEqual(await calls(tab, 'registerUser'), [
    [{ name: 'Vendedora QA', email: 'seller@example.com', password: 'Test password value 123!', role: 'SELLER' }],
    [{ name: 'Vendedora QA', email: 'seller@example.com', password: 'Test password value 123!', role: 'SELLER' }],
  ])
})

component('US 1.1 acceso privado redirige al panel del rol autenticado', 'App', {
  path: '/vendedor/inmuebles',
  role: 'BUYER',
  replies: { exploreProperties: [success(page([]))] },
}, async (tab) => {
  await tab.text('No hay más viviendas por explorar')
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Mis inmuebles')), false)
})

component('US 11.8 comprador abre el chat desde un match y el contenido HTML se presenta como texto', 'App', {
  path: '/comprador/matches',
  role: 'BUYER',
  viewport: { width: 390, height: 844, mobile: true },
  replies: {
    getConfirmedMatches: [success(page([candidate('match-chat', 'Vendedor de prueba')]))],
    openConversation: [success({ id: 'chat-1' })],
    getConversation: [success(conversation())],
    getConversationMessages: [success({
      items: [chatMessage('html-message', 1, '<img src=x onerror=alert(1)>')],
      next_before: null,
      next_after: null,
    })],
    sendConversationMessage: [success(chatMessage(
      'buyer-message', 2, '¿Te iría bien visitar el piso el viernes?', 'buyer-uid', 'BUYER',
    ))],
  },
}, async (tab) => {
  await tab.keyboardClick('Enviar mensaje a Vendedora')
  await tab.text('Vendedora QA')
  await tab.text('Piso de prueba')
  await tab.text('<img src=x onerror=alert(1)>')
  assert.equal(await tab.evaluate(() => document.querySelectorAll('.conversation__messages img').length), 0)
  assert.deepEqual(await calls(tab, 'openConversation'), [['match-chat']])
  assert.equal(await disabled(tab, '.conversation__composer button[type="submit"]'), true)
  await tab.fill('#conversation-content', 'x'.repeat(2001))
  assert.equal(await disabled(tab, '.conversation__composer button[type="submit"]'), true)
  await tab.fill('#conversation-content', '¿Te iría bien visitar el piso el viernes?')
  await tab.keyboardClick('Enviar')
  await tab.text('¿Te iría bien visitar el piso el viernes?')
  assert.deepEqual((await calls(tab, 'sendConversationMessage'))[0][1].content,
    '¿Te iría bien visitar el piso el viernes?')
  await assertNoOverflow(tab, 390)
})

component('US 11.8 vendedor consulta el chat, carga historial anterior y responde con teclado', 'App', {
  path: '/conversaciones',
  role: 'SELLER',
  viewport: { width: 1280, height: 900 },
  replies: {
    getConversations: [success(page([conversation('chat-1', {
      id: 'latest', content: 'Mensaje reciente', created_at: stamp,
    }, { id: 'buyer-uid', name: 'Comprador QA', role: 'BUYER' })]))],
    getConversation: [success(conversation('chat-1', null, {
      id: 'buyer-uid', name: 'Comprador QA', role: 'BUYER',
    }))],
    getConversationMessages: [
      success({
        items: [chatMessage('message-51', 51, 'Mensaje reciente', 'buyer-uid', 'BUYER')],
        next_before: 51,
        next_after: null,
      }),
      success({
        items: [chatMessage('message-50', 50, 'Mensaje anterior', 'buyer-uid', 'BUYER')],
        next_before: null,
        next_after: null,
      }),
    ],
    sendConversationMessage: [success(chatMessage('reply-52', 52, 'Respuesta del vendedor'))],
  },
}, async (tab) => {
  await tab.keyboardClick('Abrir conversación con Comprador QA sobre Piso de prueba')
  await tab.text('Comprador QA')
  await tab.text('Piso de prueba')
  await tab.text('Mensaje reciente')
  await tab.keyboardClick('Cargar mensajes anteriores')
  await tab.text('Mensaje anterior')
  await tab.fill('#conversation-content', 'Respuesta del vendedor')
  await tab.keyboardClick('Enviar')
  await tab.text('Respuesta del vendedor')
  await tab.text('Confirmado')
  const [send] = await calls(tab, 'sendConversationMessage')
  assert.equal(send[0], 'chat-1')
  assert.equal(send[1].content, 'Respuesta del vendedor')
  assert.match(send[1].client_message_id, /^[0-9a-f-]{36}$/)
  assert.equal(await tab.evaluate(() => document.querySelectorAll('.conversation__messages li').length), 3)
})

component('US 11.8 recibe mensajes nuevos por actualización periódica sin perder los recientes', 'App', {
  path: '/conversaciones/chat-1',
  role: 'BUYER',
  replies: {
    getConversation: [success(conversation())],
    getConversationMessages: [
      success({
        items: [chatMessage('message-51', 51, 'Mensaje reciente')],
        next_before: 51,
        next_after: null,
      }),
      success({
        items: [chatMessage('message-50', 50, 'Mensaje antiguo')],
        next_before: null,
        next_after: null,
      }),
      ...Array.from({ length: 8 }, () => success({
        items: [chatMessage('message-52', 52, 'Mensaje nuevo')],
        next_before: null,
        next_after: null,
      })),
    ],
  },
}, async (tab) => {
  await tab.evaluate(() => Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'hidden',
  }))
  await tab.text('Mensaje reciente')
  await tab.keyboardClick('Cargar mensajes anteriores')
  await tab.text('Mensaje antiguo')
  assert.equal((await calls(tab, 'getConversationMessages')).length, 2)
  await tab.evaluate(() => Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  }))
  await waitFor(async () => (await calls(tab, 'getConversationMessages')).length === 3, 'poll periódico', 12000)
  await tab.text('Mensaje nuevo')
  const requests = await tab.evaluate(() => window.qa.calls
    .filter((record) => record.name === 'getConversationMessages')
    .map(({ args }) => ({ conversationId: args[0], before: args[1].before, after: args[1].after })))
  assert.deepEqual(requests.map(({ before, after }) => [before ?? null, after ?? null]), [
    [null, null], [51, null], [null, 51],
  ])
  assert.deepEqual(
    await tab.evaluate(() => [...document.querySelectorAll('.conversation__messages li p')].map((node) => node.textContent)),
    ['Mensaje antiguo', 'Mensaje reciente', 'Mensaje nuevo'],
  )
})

component('US 11.8 conserva el texto y el identificador de cliente al reintentar un envío fallido', 'App', {
  path: '/conversaciones/chat-1',
  role: 'BUYER',
  replies: {
    getConversation: [success(conversation())],
    getConversationMessages: [success({ items: [], next_before: null, next_after: null })],
    sendConversationMessage: [
      { throw: 'Conexión interrumpida', hold: 'send-failure' },
      success(chatMessage('sent-message', 1, 'Visita el viernes', 'buyer-uid', 'BUYER')),
    ],
  },
}, async (tab) => {
  await tab.fill('#conversation-content', 'Visita el viernes')
  await tab.keyboardClick('Enviar')
  await tab.text('Enviando…')
  await release(tab, 'send-failure')
  await tab.text('No enviado')
  await tab.text('No hay conexión con el servidor. Puedes reintentarlo.')
  await tab.keyboardClick('Reintentar envío')
  await tab.text('Confirmado')
  assert.equal(await tab.evaluate(() => document.querySelector('#conversation-content').value), '')
  const attempts = await tab.evaluate(() => window.qa.calls
    .filter((record) => record.name === 'sendConversationMessage')
    .map(({ args }) => ({ conversationId: args[0], payload: args[1] })))
  assert.equal(attempts.length, 2)
  assert.deepEqual(attempts[0], attempts[1])
  assert.equal(await tab.evaluate(() => document.querySelectorAll('.conversation__messages li').length), 1)
})

component('US 11.8 el enlace de notificación abre la conversación indicada y respeta el 404 de permisos', 'App', {
  path: '/notificaciones',
  role: 'BUYER',
  replies: {
    getNotifications: Array.from({ length: 2 }, () => success(page([
      {
        id: 'notice-1',
        type: 'MESSAGE',
        message: 'Tienes un mensaje nuevo.',
        conversation_id: 'chat-1',
        created_at: stamp,
      },
      {
        id: 'notice-forbidden',
        type: 'MESSAGE',
        message: 'Otro mensaje.',
        conversation_id: 'chat-forbidden',
        created_at: stamp,
      },
    ]))),
    getConversation: [success(conversation()), error(404, 'No autorizado')],
    getConversationMessages: [success({ items: [], next_before: null, next_after: null })],
  },
}, async (tab) => {
  await tab.keyboardClick('Abrir conversación')
  await tab.text('Vendedora QA')
  assert.deepEqual(await tab.evaluate(() => window.qa.calls
    .filter((record) => record.name === 'getConversation')
    .map(({ args }) => args[0])), ['chat-1'])
  await tab.click('Notificaciones')
  await tab.text('Otro mensaje.')
  await tab.evaluate(() => [...document.querySelectorAll('a')].find((link) =>
    link.href.endsWith('/conversaciones/chat-forbidden')).click())
  await tab.text('No se encontró esta conversación o no tienes acceso.')
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Sin mensajes todavía')), false)
  assert.equal((await calls(tab, 'getConversationMessages')).length, 1)
})

component('US 11.8 cambiar de chat aborta la carga anterior y no mezcla los mensajes', 'App', {
  path: '/conversaciones/chat-1',
  role: 'BUYER',
  replies: {
    getConversation: [success(conversation()), success(conversation('chat-2'))],
    getConversationMessages: [
      success({ items: [chatMessage('chat-1-message', 1, 'Solo chat uno')], next_before: 1, next_after: null }),
      { ...success({ items: [chatMessage('old-pending', 0, 'Respuesta tardía')], next_before: null, next_after: null }), hold: 'old-history' },
      success({ items: [chatMessage('chat-2-message', 1, 'Solo chat dos', 'seller-uid', 'SELLER', 'chat-2')], next_before: null, next_after: null }),
    ],
    getConversations: [success(page([conversation('chat-2')]))],
  },
}, async (tab) => {
  await tab.text('Solo chat uno')
  await tab.keyboardClick('Cargar mensajes anteriores')
  await waitFor(async () => (await calls(tab, 'getConversationMessages')).length === 2, 'historial anterior pendiente')
  await tab.evaluate(() => document.querySelector('.dashboard-back-link').click())
  await tab.text('Mensajes')
  await tab.keyboardClick('Abrir conversación con Vendedora QA sobre Piso de prueba')
  await tab.text('Solo chat dos')
  assert.equal(await tab.evaluate(() => window.qa.calls
    .filter((record) => record.name === 'getConversationMessages')[1].args[1].signal.aborted), true)
  await release(tab, 'old-history')
  await tab.text('Solo chat dos')
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Solo chat uno')), false)
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Respuesta tardía')), false)
  assert.deepEqual(await tab.evaluate(() => window.qa.calls
    .filter((record) => record.name === 'getConversation')
    .map(({ args }) => args[0])), ['chat-1', 'chat-2'])
})

component('US 11.8 cerrar sesión limpia el chat, detiene consultas y permite recuperar el historial', 'App', {
  path: '/conversaciones/chat-1',
  role: 'BUYER',
  replies: {
    getConversation: [success(conversation()), success(conversation()), success(conversation('chat-1', null, {
      id: 'buyer-uid', name: 'Comprador QA', role: 'BUYER',
    }))],
    getConversationMessages: [
      success({ items: [chatMessage('private-message', 1, 'Mensaje privado')], next_before: null, next_after: null }),
      { ...success({ items: [], next_before: null, next_after: null }), hold: 'poll-on-logout' },
      success({ items: [chatMessage('private-message', 1, 'Mensaje privado')], next_before: null, next_after: null }),
      success({ items: [chatMessage('private-message', 1, 'Mensaje privado')], next_before: null, next_after: null }),
    ],
    exploreProperties: [success(page([]))],
    getActiveProperties: [success({ properties: [] })],
    getNotifications: [success(page([]))],
    login: [
      success({ uid: 'buyer-uid', name: 'Comprador QA', role: 'BUYER' }),
      success({ uid: 'seller-uid', name: 'Vendedora QA', role: 'SELLER' }),
    ],
    getConversations: [
      success(page([conversation('chat-1', {
        id: 'private-message', content: 'Mensaje privado', created_at: stamp,
      })])),
      success(page([conversation('chat-1', {
        id: 'private-message', content: 'Mensaje privado', created_at: stamp,
      }, { id: 'buyer-uid', name: 'Comprador QA', role: 'BUYER' })])),
    ],
  },
}, async (tab) => {
  const waitForHistory = (name) => waitFor(() => tab.evaluate((expected) =>
    document.querySelector('.conversation__header h1')?.innerText.includes(expected) &&
    document.querySelector('.conversation__messages')?.innerText.includes('Mensaje privado'),
  name), `Historial del chat con ${name}`)
  await waitForHistory('Vendedora QA')
  await tab.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await waitFor(async () => (await calls(tab, 'getConversationMessages')).length === 2, 'poll iniciado')
  await tab.click('Cerrar sesión')
  await tab.text('Encuentra tu')
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Mensaje privado')), false)
  assert.equal(await tab.evaluate(() => window.qa.calls
    .filter((record) => record.name === 'getConversationMessages')[1].args[1].signal.aborted), true)
  await release(tab, 'poll-on-logout')
  await new Promise((resolve) => setTimeout(resolve, 5200))
  assert.equal((await calls(tab, 'getConversationMessages')).length, 2)
  await tab.click('Iniciar sesión', 'header')
  await tab.text('Accede a tu cuenta')
  await tab.fill('#email', 'buyer@example.com')
  await tab.fill('#password', 'password de prueba')
  await tab.keyboardClick('Iniciar sesión')
  await tab.text('No hay más viviendas por explorar')
  await tab.keyboardClick('Mensajes')
  await tab.text('Vendedora QA')
  await tab.keyboardClick('Abrir conversación con Vendedora QA sobre Piso de prueba')
  await waitForHistory('Vendedora QA')
  await tab.click('Cerrar sesión')
  await tab.text('Encuentra tu')
  await tab.click('Iniciar sesión', 'header')
  await tab.text('Accede a tu cuenta')
  await tab.fill('#email', 'seller@example.com')
  await tab.fill('#password', 'password de prueba')
  await tab.keyboardClick('Iniciar sesión')
  await tab.text('Sin inmuebles publicados')
  await tab.keyboardClick('Mensajes')
  await tab.text('Comprador QA')
  await tab.keyboardClick('Abrir conversación con Comprador QA sobre Piso de prueba')
  await waitForHistory('Comprador QA')
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Cerrar sesión')), true)
  assert.equal(await tab.evaluate(() => window.qa.calls.filter((record) => record.name === 'login').length), 2)
})

component('US 11.8 presenta estados vacíos, errores recuperables y sesión expirada', 'App', {
  path: '/conversaciones',
  role: 'BUYER',
  replies: {
    getConversations: [
      error(503, 'Servicio no disponible'),
      success(page([conversation('chat-expired')])),
    ],
    getConversation: [error(401, 'Sesión caducada')],
  },
}, async (tab) => {
  await tab.text('No se pudieron cargar tus conversaciones.')
  await tab.click('Reintentar')
  await tab.keyboardClick('Abrir conversación con Vendedora QA sobre Piso de prueba')
  await tab.text('Encuentra tu')
  assert.equal(await tab.evaluate(() => window.qa.expireCount), 1)
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('Sesión caducada')), false)
})

component('US 12 conserva la bio si falla la descarga de la foto', 'App', {
  path: '/mi-perfil', role: 'SELLER',
  replies: {
    getOwnPresentation: [success({ uid: 'fixture', bio: 'Mi bio', photo_url: '/api/users/fixture/profile/photo' })],
    getPresentationPhoto: [{ throw: 'offline' }],
  },
}, async (tab) => {
  await tab.text('No se pudo cargar la fotografía guardada.')
  assert.equal(await tab.evaluate(() => document.querySelector('textarea').value), 'Mi bio')
})

component('US 12 identifica dos vendedores sin precargar sus presentaciones', 'App', {
  path: '/comprador/inicio', role: 'BUYER',
  replies: {
    exploreProperties: [success(page([
      { ...home, seller_id: 'ana', seller_name: 'Ana' },
      { ...home, id: 'next', seller_id: 'luis', seller_name: 'Luis' },
    ]))],
    decideProperty: [success({ decision: { listing_id: 'home', value: 'PASS' }, match: null })],
    getPresentation: [success({ id: 'luis', role: 'SELLER', name: 'Luis', bio: '', photo_url: null })],
  },
}, async (tab) => {
  await tab.text('Ana')
  assert.equal(await tab.evaluate(() => document.querySelector('.presentation-profile-identity .profile-portrait').textContent), 'A')
  await tab.evaluate(() => document.querySelector('button[aria-label="No me interesa"]').click())
  await tab.text('Luis')
  assert.deepEqual(await calls(tab, 'getPresentation'), [])
  await tab.click('Ver presentación de Luis')
  await tab.text('Este usuario todavía no ha añadido una presentación.')
  assert.equal((await calls(tab, 'getPresentation'))[0][0], 'luis')
})
