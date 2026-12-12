import { Route, Routes } from 'react-router-dom'
import { BuyerHome } from '../src/pages/BuyerHome'
import { BuyerMatchesPage } from '../src/pages/BuyerMatchesPage'
import { NotificationsPage } from '../src/pages/NotificationsPage'
import { PropertyEdit } from '../src/pages/PropertyEdit'
import { SellerPropertiesPage } from '../src/pages/SellerPropertiesPage'

export function Journey() {
  return (
    <Routes>
      <Route path="/vendedor/inmuebles" element={<SellerPropertiesPage />} />
      <Route path="/vendedor/inmuebles/:propertyId/editar" element={<PropertyEdit />} />
      <Route path="/comprador/inicio" element={<BuyerHome />} />
      <Route path="/comprador/matches" element={<BuyerMatchesPage />} />
      <Route path="/notificaciones" element={<NotificationsPage />} />
      <Route path="*" element={<p>Ruta de prueba no disponible.</p>} />
    </Routes>
  )
}
