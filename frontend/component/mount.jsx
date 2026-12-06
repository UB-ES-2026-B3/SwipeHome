import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SellerMatchesPage } from '../src/pages/SellerMatchesPage'
import { SellerPropertiesPage } from '../src/pages/SellerPropertiesPage'
import { PropertyEdit } from '../src/pages/PropertyEdit'
import { SearchPreferencesForm } from '../src/components/SearchPreferencesForm'
import { BuyerHome } from '../src/pages/BuyerHome'
import { BuyerMatchesPage } from '../src/pages/BuyerMatchesPage'
import { BuyerProposalsPage } from '../src/pages/BuyerProposalsPage'
import App from '../src/App'
import { Journey } from './journey.jsx'
import '../src/index.css'

const components = { SellerMatchesPage, SellerPropertiesPage, PropertyEdit, SearchPreferencesForm, BuyerHome, BuyerMatchesPage, BuyerProposalsPage, Journey, App }
const root = createRoot(document.getElementById('root'))
const deferred = new Map()
const logout = async () => true
window.confirm = (message) => { window.qa.confirmations.push(message); return window.qa.confirmResult }

window.qa = {
  calls: [],
  confirmations: [],
  unexpected: [],
  replies: {},
  auth: null,
  mount(name, options) {
    this.replies = options.replies
    this.calls = []
    this.confirmations = []
    this.unexpected = []
    this.mountCount = (this.mountCount || 0) + 1
    this.confirmResult = options.confirmResult ?? true
    this.auth = {
      user: options.user === undefined
        ? { name: 'Cuenta de prueba', uid: options.uid || 'fixture', role: options.role || 'BUYER' }
        : options.user,
      loading: false,
      setUser: (user) => { this.auth.user = user },
      logout,
      expireSession: logout,
    }
    const Component = components[name]
    root.render(
      <MemoryRouter key={this.mountCount} initialEntries={[options.path || '/']}>
        {name === 'App' ? <Component /> : (
          <Routes>
            {name === 'PropertyEdit' && <Route path="/vendedor/inmuebles/:propertyId/editar" element={<Component />} />}
            {name === 'PropertyEdit' && <Route path="/vendedor/inmuebles" element={<p>Lista de inmuebles</p>} />}
            <Route path="*" element={<Component />} />
          </Routes>
        )}
      </MemoryRouter>,
    )
  },
  async call(name, args) {
    this.calls.push({ name, args })
    const response = this.replies[name]?.shift()
    if (!response) {
      this.unexpected.push(name)
      throw new Error(`Sin respuesta configurada para ${name}`)
    }
    if (response.hold) {
      const gate = Promise.withResolvers()
      deferred.set(response.hold, gate.resolve)
      await gate.promise
    }
    return { ok: response.status >= 200 && response.status < 300, ...response }
  },
  release(name) {
    const release = deferred.get(name)
    if (!release) throw new Error(`La petición ${name} todavía no se inició.`)
    deferred.delete(name)
    release()
  },
}
