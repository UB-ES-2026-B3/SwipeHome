import assert from 'node:assert/strict'
import { text as readStream } from 'node:stream/consumers'
import { assertNoOverflow, scopeForText, startApp } from './browser-app.mjs'
import { waitFor } from './chromium.mjs'

const input = JSON.parse(await readStream(process.stdin))
const app = await startApp(input)
const { account, chromium, open } = app
const title = input.listingTitle
const mobile = { width: 390, height: 844, mobile: true }
const network = { latency: 0, downloadThroughput: -1, uploadThroughput: -1 }

async function selectListing(seller, name) {
  await waitFor(() => seller.evaluate(() =>
    Boolean(document.querySelector('.seller-matches__property .property-card__body')),
  ), 'vivienda de vendedor cargada')
  for (let index = 0; index < 5; index++) {
    if (await seller.evaluate((expected) =>
      document.querySelector('.seller-matches__property .property-card__body')?.innerText.includes(expected),
    name)) return
    const canAdvance = await seller.evaluate(() => {
      const next = document.querySelector('[aria-label="Vivienda siguiente"]')
      return Boolean(next && !next.disabled)
    })
    if (!canAdvance) break
    await seller.click('Vivienda siguiente')
  }
  throw new Error(`No se encontró la vivienda ${name} en Matches del Vendedor.`)
}

async function setSelect(tab, selector, value) {
  await tab.evaluate((query, selected) => {
    const element = document.querySelector(query)
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set
    setter.call(element, selected)
    element.dispatchEvent(new Event('change', { bubbles: true }))
  }, selector, value)
}

async function addPhoto(tab, contents) {
  await tab.evaluate((encoded) => {
    const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))
    const transfer = new DataTransfer()
    transfer.items.add(new File([bytes], 'added.jpg', { type: 'image/jpeg' }))
    const inputElement = document.querySelector('#property-photos-input')
    inputElement.files = transfer.files
    inputElement.dispatchEvent(new Event('change', { bubbles: true }))
  }, contents)
  await waitFor(() => tab.evaluate(() =>
    document.querySelectorAll('.property-photos__item').length === 3,
  ), 'fotografía añadida en el formulario')
}

try {
  const seller = await account('seller', mobile)
  await open(seller, '/vendedor/inmuebles')
  await seller.text('Mis inmuebles')
  await seller.text(title)
  await assertNoOverflow(seller, 390)

  let card = await scopeForText(seller, '.seller-properties__card', title)
  await seller.click('Editar inmueble', card)
  await seller.text('Editar inmueble')
  await seller.fill('#property-title', 'Título descartado')
  await seller.click('Cancelar')
  await seller.text(title)
  assert.equal(await seller.evaluate(() =>
    document.querySelector('#property-title') === null,
  ), true)

  card = await scopeForText(seller, '.seller-properties__card', title)
  await seller.click('Editar inmueble', card)
  await seller.text('Editar inmueble')
  await seller.fill('#property-title', 'Piso reformado desde navegador')
  await seller.fill('#property-street', 'Carrer de QA 12')
  await seller.fill('#property-city', 'Girona')
  await seller.fill('#property-postal_code', '17001')
  await seller.fill('#property-description', 'Edición persistida desde la interfaz real.')
  await seller.fill('#property-price', 'invalid')
  await seller.fill('#property-surface', '70')
  await seller.fill('#property-bedrooms', '3')
  await seller.fill('#property-bathrooms', '2')
  await seller.fill('#property-people', '4')
  await setSelect(seller, '#property-shared_accommodation', 'Sí')
  await addPhoto(seller, input.addedPhoto)
  await seller.click('Mover fotografía 3 hacia delante')
  await seller.click('Mover fotografía 2 hacia delante')
  await seller.click('Retirar fotografía 3')

  await seller.click('Guardar cambios')
  await waitFor(() => seller.evaluate(() =>
    document.querySelector('#property-price')?.getAttribute('aria-invalid') === 'true',
  ), 'precio no válido rechazado en cliente')
  await seller.fill('#property-price', '1100')

  await seller.send('Network.emulateNetworkConditions', { ...network, offline: true })
  await seller.click('Guardar cambios')
  await seller.text('No se pudo conectar con el servidor. Tus datos y fotografías se conservan; inténtalo de nuevo.')
  assert.equal(await seller.evaluate(() => document.querySelector('#property-title').value), 'Piso reformado desde navegador')
  assert.equal(await seller.evaluate(() => document.querySelectorAll('.property-photos__item').length), 2)
  await seller.send('Network.emulateNetworkConditions', { ...network, offline: false })
  await seller.keyboardClick('Guardar cambios')
  await seller.text('Cambios guardados')
  await seller.click('Volver a mis inmuebles')
  await seller.text('Piso reformado desde navegador')

  card = await scopeForText(seller, '.seller-properties__card', 'Piso reformado desde navegador')
  await seller.click('Pausar', card)
  await seller.text('Estado: Pausado')
  assert.equal(await seller.evaluate(() => document.body.innerText.includes('Inmueble pausado.')), false)

  const eligible = await account('pending', mobile)
  await open(eligible, '/comprador/inicio')
  await eligible.text('No hay más viviendas por explorar')

  card = await scopeForText(seller, '.seller-properties__card', 'Piso reformado desde navegador')
  await seller.click('Reactivar', card)
  await seller.text('Estado: Activo')
  assert.equal(await seller.evaluate(() => document.body.innerText.includes('Inmueble reactivado.')), false)
  await eligible.send('Page.reload', { ignoreCache: true })
  await eligible.text('Piso reformado desde navegador')

  const stale = await account('declined', mobile)
  await stale.text('Piso reformado desde navegador')
  // Mantiene la vista obsoleta para comprobar que el servidor rechaza la decisión tras el cierre.
  await stale.send('Network.setBlockedURLs', {
    urls: [`${new URL(input.backend).origin}/api/inmuebles/*/exploracion*`],
  })
  const excluded = await account('other', mobile)
  await excluded.text('No hay más viviendas por explorar')
  assert.equal(await excluded.evaluate(() => document.body.innerText.includes('Piso reformado desde navegador')), false)

  const buyer = await account('buyer', mobile)
  await open(buyer, '/comprador/inicio')
  await buyer.text('Piso reformado desde navegador')
  await buyer.keyboardClick('Me interesa')

  await open(seller, '/vendedor/matches')
  await selectListing(seller, 'Piso reformado desde navegador')
  await seller.text('Pendientes')
  await seller.click(`Me interesa: Cuenta buyer, Piso reformado desde navegador`)
  await seller.text('Cuenta buyer')
  await seller.click('Confirmados')
  await seller.click('Proponer selección: Cuenta buyer, Piso reformado desde navegador')
  await seller.text('Propuesta enviada.')
  await seller.text('Pendiente')

  await open(seller, '/vendedor/inmuebles')
  await seller.text('Hay una propuesta pendiente; la gestión está bloqueada.')
  card = await scopeForText(seller, '.seller-properties__card', 'Piso reformado desde navegador')
  assert.equal(await seller.evaluate((selector) => {
    const buttons = [...document.querySelector(selector).querySelectorAll('button')]
    return buttons.filter((button) => ['Editar inmueble', 'Pausar', 'Reactivar', 'Retirar'].includes(button.textContent.trim()))
      .every((button) => button.disabled)
  }, card), true)
  await open(seller, `/vendedor/inmuebles/${input.listingId}/editar`)
  await seller.text('no se puede editar por su estado o por una propuesta pendiente')

  await open(buyer, '/comprador/propuestas')
  await buyer.text('Piso reformado desde navegador')
  await buyer.keyboardClick('Rechazar')
  await buyer.text('La propuesta ha sido rechazada.')

  await open(seller, '/vendedor/inmuebles')
  await seller.text('Estado: Activo')
  card = await scopeForText(seller, '.seller-properties__card', 'Piso reformado desde navegador')
  await seller.click('Retirar', card)
  assert.ok(seller.confirmations.some((message) =>
    message.includes('Piso reformado desde navegador') && message.includes('historial'),
  ))
  await seller.text('Estado: Cerrado')
  assert.equal(await seller.evaluate(() => document.body.innerText.includes('Inmueble retirado; su historial se conserva.')), false)
  await assertNoOverflow(seller, 390)

  await open(buyer, '/comprador/matches')
  await buyer.text('Piso reformado desde navegador')
  await buyer.text('Anuncio cerrado')
  await open(buyer, '/notificaciones')
  await buyer.text('Retirada por el propietario')

  await stale.click('Me interesa')
  await stale.text('No hay más viviendas por explorar.')
  await stale.text('Esta vivienda ya tenía una decisión. Actualizando el explorador…')
  assert.equal(await stale.evaluate(() => document.querySelector('.buyer-swipe-card')), null)

  await seller.send('Emulation.setDeviceMetricsOverride', {
    width: 1280, height: 900, deviceScaleFactor: 1, mobile: false,
  })
  await open(seller, '/vendedor/inmuebles')
  await seller.text('Estado: Cerrado')
  await assertNoOverflow(seller, 1280)
  console.log('gestión US10.8: edición, estados, filtros, selección, historial y cierre correcto')
} catch (error) {
  await chromium.capture('management-failed')
  throw error
} finally {
  await app.close()
}
