import { Navigate, Route, Routes, useParams } from 'react-router-dom'
import { useAuth } from './hooks/useAuth'
import { BuyerHome } from './pages/BuyerHome'
import { BuyerMatchesPage } from './pages/BuyerMatchesPage'
import { BuyerProposalsPage } from './pages/BuyerProposalsPage'
import { ExplorerListingPage } from './pages/ExplorerListingPage'
import { ConversationPage } from './pages/ConversationPage'
import { ConversationsPage } from './pages/ConversationsPage'
import { LandingPage } from './pages/LandingPage'
import { LoginPage } from './pages/LoginPage'
import { PropertyPublish } from './pages/PropertyPublish'
import { PropertyEdit } from './pages/PropertyEdit'
import { NotificationsPage } from './pages/NotificationsPage'
import { ProfilePage } from './pages/ProfilePage'
import { RegisterPage } from './pages/RegisterPage'
import { RegisterChoicePage } from './pages/RegisterChoicePage'
import { SellerHome } from './pages/SellerHome'
import { SellerPropertiesPage } from './pages/SellerPropertiesPage'
import { SellerMatchesPage } from './pages/SellerMatchesPage'

/**
 * Ruta protegida: redirige a '/' si no autenticado.
 * Redirige al inicio del rol correcto si el rol requerido no coincide.
 */
function PrivateRoute({ children, requiredRole }) {
  const { user, loading } = useAuth()

  if (loading) {
    return (
      <div className="page-loading" aria-label="Cargando…">
        <div className="page-loading__spinner" aria-hidden="true" />
      </div>
    )
  }

  if (!user) return <Navigate to="/" replace />

  if (requiredRole && user.role !== requiredRole) {
    return (
      <Navigate
        to={user.role === 'SELLER' ? '/vendedor/inicio' : '/comprador/inicio'}
        replace
      />
    )
  }

  return children
}

function ConversationRoute() {
  const { conversationId } = useParams()
  return <ConversationPage key={conversationId} />
}

export default function App() {
  return (
    <Routes>
      {/* Landing / página principal */}
      <Route path="/" element={<LandingPage />} />

      {/* Formulario de registro standalone (acceso directo por URL) */}
      <Route path="/registro" element={<RegisterChoicePage />} />
      <Route path="/registro/comprador" element={<RegisterPage role="BUYER" />} />
      <Route path="/registro/vendedor" element={<RegisterPage role="SELLER" />} />

      {/* Formulario de inicio de sesión */}
      <Route path="/login" element={<LoginPage />} />

      {/* Inicio Vendedor */}
      <Route
        path="/vendedor"
        element={<Navigate to="/vendedor/inicio" replace />}
      />
      <Route
        path="/vendedor/inicio"
        element={
          <PrivateRoute requiredRole="SELLER">
            <SellerHome />
          </PrivateRoute>
        }
      />

      <Route
        path="/vendedor/matches"
        element={
          <PrivateRoute requiredRole="SELLER">
            <SellerMatchesPage />
          </PrivateRoute>
        }
      />

      <Route
        path="/vendedor/inmuebles"
        element={
          <PrivateRoute requiredRole="SELLER">
            <SellerPropertiesPage />
          </PrivateRoute>
        }
      />
      <Route
        path="/vendedor/inmuebles/:propertyId/editar"
        element={
          <PrivateRoute requiredRole="SELLER">
            <PropertyEdit />
          </PrivateRoute>
        }
      />

      {/* Inicio Comprador */}
      <Route
        path="/comprador/inicio"
        element={
          <PrivateRoute requiredRole="BUYER">
            <BuyerHome />
          </PrivateRoute>
        }
      />

      <Route
        path="/inmuebles/:propertyId"
        element={
          <PrivateRoute requiredRole="BUYER">
            <ExplorerListingPage />
          </PrivateRoute>
        }
      />

      <Route
        path="/comprador/matches"
        element={
          <PrivateRoute requiredRole="BUYER">
            <BuyerMatchesPage />
          </PrivateRoute>
        }
      />

      <Route
        path="/comprador/propuestas"
        element={
          <PrivateRoute requiredRole="BUYER">
            <BuyerProposalsPage />
          </PrivateRoute>
        }
      />

      {/* Solo un Vendedor autenticado puede abrir el formulario. */}
      <Route
        path="/publicar"
        element={
          <PrivateRoute requiredRole="SELLER">
            <PropertyPublish />
          </PrivateRoute>
        }
      />

      <Route
        path="/mi-perfil"
        element={
          <PrivateRoute>
            <ProfilePage />
          </PrivateRoute>
        }
      />

      <Route
        path="/notificaciones"
        element={
          <PrivateRoute>
            <NotificationsPage />
          </PrivateRoute>
        }
      />

      <Route
        path="/conversaciones"
        element={
          <PrivateRoute>
            <ConversationsPage />
          </PrivateRoute>
        }
      />
      <Route
        path="/conversaciones/:conversationId"
        element={
          <PrivateRoute>
            <ConversationRoute />
          </PrivateRoute>
        }
      />

      {/* Cualquier ruta no definida → landing */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
