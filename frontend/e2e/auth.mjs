import assert from 'node:assert/strict'
import { text as readStream } from 'node:stream/consumers'
import { startApp } from './browser-app.mjs'
import { waitFor } from './chromium.mjs'

const input = JSON.parse(await readStream(process.stdin))
const app = await startApp(input)
const { chromium, open, pathOf } = app

async function register(tab, role, name, email, password) {
  await open(tab, `/registro/${role}`)
  await tab.fill('#name', name)
  await tab.fill('#email', email)
  await tab.fill('#password', password)
  await tab.keyboardClick('Crear cuenta')
}

try {
  const buyer = await chromium.tab()
  await open(buyer, '/registro/comprador')
  await waitFor(() => buyer.evaluate(() => Boolean(document.querySelector('#name'))), 'formulario de registro')
  await buyer.click('Crear cuenta', 'form')
  await buyer.text('El nombre es obligatorio.')
  await buyer.text('El email es obligatorio.')
  await buyer.text('La contraseña es obligatoria.')

  await register(buyer, 'comprador', 'Compradora QA', input.buyerEmail, input.newPassword)
  await waitFor(async () => await pathOf(buyer) === '/comprador/inicio', 'registro del Comprador')
  await buyer.text('Piso luminoso')
  await buyer.click('Cerrar sesión')
  await waitFor(async () => await pathOf(buyer) === '/', 'cierre de sesión del Comprador')

  const seller = await chromium.tab()
  await register(seller, 'vendedor', 'Vendedora QA', input.sellerEmail, input.newPassword)
  await waitFor(async () => await pathOf(seller) === '/vendedor/inicio', 'registro del Vendedor')
  await seller.text('Sin inmuebles publicados')
  await seller.click('Cerrar sesión')
  await waitFor(async () => await pathOf(seller) === '/', 'cierre de sesión del Vendedor')

  await register(seller, 'comprador', 'Cuenta duplicada', input.buyerEmail, input.newPassword)
  await seller.text('El email ya está registrado.')

  await open(seller, '/login')
  await seller.fill('#email', input.sellerEmail)
  await seller.fill('#password', 'incorrecta')
  await seller.keyboardClick('Iniciar sesión')
  await seller.text('Email o contraseña incorrectos.')
  await waitFor(() => seller.evaluate(() => {
    const submit = document.querySelector('form button[type=submit]')
    return Boolean(submit && !submit.disabled)
  }), 'formulario de login disponible')
  await seller.fill('#password', input.newPassword)
  await waitFor(() => seller.evaluate((password) => {
    const field = document.querySelector('#password')
    return field?.value === password && !document.querySelector('form [role="alert"]')
  }, input.newPassword), 'contraseña corregida en el formulario de login')
  await seller.keyboardClick('Iniciar sesión')
  await waitFor(async () => {
    const { path, error } = await seller.evaluate(() => ({
      path: location.pathname,
      error: document.querySelector('form [role="alert"]')?.innerText,
    }))
    if (error) throw new Error(`Login del Vendedor: ${error}`)
    return path === '/vendedor/inicio'
  }, 'login del Vendedor')
  await seller.text('Sin inmuebles publicados')

  const beforeReload = await seller.evaluate(() => performance.timeOrigin)
  await seller.send('Page.reload', { ignoreCache: true })
  await waitFor(async () => await seller.evaluate((value) => performance.timeOrigin !== value, beforeReload), 'recarga con sesión')
  await seller.text('Sin inmuebles publicados')

  await open(seller, '/comprador/inicio')
  await waitFor(async () => await pathOf(seller) === '/vendedor/inicio', 'protección de ruta por rol')
  await seller.text('Sin inmuebles publicados')
  await seller.click('Cerrar sesión')
  await waitFor(async () => await pathOf(seller) === '/', 'logout final')
  await open(seller, '/vendedor/inmuebles')
  await waitFor(async () => await pathOf(seller) === '/', 'ruta protegida sin sesión')
  assert.equal(await seller.evaluate(() => document.body.innerText.includes('Mis inmuebles')), false)
  console.log('registro, validación, login, persistencia de sesión y rutas de rol: recorrido correcto')
} catch (error) {
  await chromium.capture('auth-failed')
  throw error
} finally {
  await app.close()
}
