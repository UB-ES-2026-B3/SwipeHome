import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SellerMatchesPage } from '../src/pages/SellerMatchesPage'
import { SellerPropertiesPage } from '../src/pages/SellerPropertiesPage'
import { PropertyEdit } from '../src/pages/PropertyEdit'
import { SearchPreferencesForm } from '../src/components/SearchPreferencesForm'
import { BuyerHome } from '../src/pages/BuyerHome'
import { BuyerMatchesPage } from '../src/pages/BuyerMatchesPage'
import { BuyerProposalsPage } from '../src/pages/BuyerProposalsPage'
import { ProfilePage } from '../src/pages/ProfilePage'
import { NotificationsPage } from '../src/pages/NotificationsPage'
import App from '../src/App'
import { Journey } from './journey.jsx'
import '../src/index.css'

const components = { SellerMatchesPage, SellerPropertiesPage, PropertyEdit, SearchPreferencesForm, BuyerHome, BuyerMatchesPage, BuyerProposalsPage, ProfilePage, NotificationsPage, Journey, App }
const root = createRoot(document.getElementById('root'))
const deferred = new Map()
window.confirm = (message) => { window.qa.confirmations.push(message); return window.qa.confirmResult }

window.qa = {
  calls: [],
  confirmations: [],
  unexpected: [],
  replies: {},
  auth: null,
  currentMount: null,
  logoutCount: 0,
  expireCount: 0,
  render() {
    const { name, options } = this.currentMount
    const Component = components[name]
    root.render(
      <MemoryRouter key={this.mountCount} initialEntries={[options.path || '/']}>
        {name === 'App' ? <Component /> : (
          <Routes>
            {name === 'NotificationJourney' && <Route path="/notificaciones" element={<NotificationsPage />} />}
            {name === 'NotificationJourney' && <Route path="/comprador/inicio" element={<BuyerHome />} />}
            {name === 'PropertyEdit' && <Route path="/vendedor/inmuebles/:propertyId/editar" element={<Component />} />}
            {name === 'PropertyEdit' && <Route path="/vendedor/inmuebles" element={<p>Lista de inmuebles</p>} />}
            {name !== 'NotificationJourney' && <Route path="*" element={<Component />} />}
          </Routes>
        )}
      </MemoryRouter>,
    )
  },
  mount(name, options) {
    this.replies = options.replies
    this.calls = []
    this.confirmations = []
    this.unexpected = []
    this.mountCount = (this.mountCount || 0) + 1
    this.confirmResult = options.confirmResult ?? true
    this.logoutCount = 0
    this.expireCount = 0
    this.currentMount = { name, options }
    const logout = async () => {
      this.logoutCount += 1
      this.auth.user = null
      this.render()
      return true
    }
    this.auth = {
      user: options.user === undefined
        ? { name: 'Cuenta de prueba', uid: options.uid || 'fixture', role: options.role || 'BUYER' }
        : options.user,
      loading: false,
      setUser: (user) => { this.auth.user = user },
      logout,
      expireSession: async () => {
        this.calls.push({ name: 'expireSession', args: [] })
        this.expireCount += 1
        if (name === 'BuyerHome') return true
        return logout()
      },
    }
    this.render()
  },
  async call(name, args) {
    this.calls.push({ name, args })
    let response = this.replies[name]?.shift()
    if (!response && name === 'getPresentation') {
      response = {
        status: 200,
        data: { id: args[0], name: 'Usuario de prueba', role: 'BUYER', bio: '', photo_url: null },
      }
    }
    if (!response) {
      this.unexpected.push(name)
      throw new Error(`Sin respuesta configurada para ${name}`)
    }
    if (response.hold) {
      const gate = Promise.withResolvers()
      deferred.set(response.hold, gate.resolve)
      await gate.promise
    }
    if (response.throw) throw new TypeError(response.throw)
    return { ok: response.status >= 200 && response.status < 300, ...response }
  },
  release(name) {
    const release = deferred.get(name)
    if (!release) throw new Error(`La petición ${name} todavía no se inició.`)
    deferred.delete(name)
    release()
  },
}
