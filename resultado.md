# Resultado US10.7 — APIs, permisos y gestión de archivos

## Evidencia por criterio

| CA | Prueba / comprobación | Resultado |
|---|---|---|
| CA-01 | `ProposalFirestoreTests.test_edit_validation_photos_versions_pause_reactivation_and_withdrawal`: GET propio/ajeno y disponibilidad en Firestore Emulator. `SellerHome` renderiza Disponible/En pausa/Cerrado y motivo. | Pasa con mocks de identidad. UI sin comprobación visual en navegador. |
| CA-02 | La prueba anterior edita los campos válidos y lee valores/version desde un cliente nuevo. | Pasa con mocks de identidad; persistencia Firestore Emulator. |
| CA-03 | `test_edit_validation_photos_versions_pause_reactivation_and_withdrawal` verifica conservación, orden y rechazo de colección vacía. `test_photo_replacement_removal_failure_cleanup_and_invalid_upload` añade/retira archivos y rechaza formato inválido. | Pasa con Azure mock. |
| CA-04 | Prueba de gestión comprueba que PAUSED desaparece del explorador, rechaza interés y ACTIVE lo vuelve a incluir. | Pasa con mocks de identidad; Firestore Emulator. |
| CA-05 | Prueba de gestión comprueba retirada a CLOSED, historial de match conservado, interés nuevo rechazado y aviso único tras reintento. | Pasa con mocks de identidad; Firestore Emulator. |
| CA-06 | `test_http_creation_resolution_codes_and_mutation_lock`, `test_reject_cancel_and_paused_release_lock` y `test_selection_edit_and_withdraw_race_preserves_atomic_closure`. | Pasa con mocks de identidad; Firestore Emulator. |
| CA-07 | Prueba de gestión: otro SELLER obtiene lista vacía y 404 al editar/retirar anuncio ajeno; suite US9 cubre autenticación y roles. | Pasa con mocks de identidad; Firestore Emulator. |
| CA-08 | Valores inválidos individuales para cada campo; `test_two_concurrent_edits_with_same_version_do_not_overwrite` inicia dos hilos simultáneos con la misma versión y comprueba un único ganador. También compite edición/retirada. | Pasa; concurrencia real por hilos contra Firestore Emulator. |
| CA-09 | Lectura tras recarga con cliente nuevo; fallo antes del commit con verificación de compensación, respuesta perdida tras commit y reconciliación, y fallo de avisos con rollback de estado final. | Pasa con mocks de Azure/fallos; persistencia Firestore Emulator. |

Pruebas de coordinación adicional: `test_selection_edit_and_withdraw_race_preserves_atomic_closure`
ejecuta aceptación, edición y retirada simultáneamente y comprueba selección
ACCEPTED y anuncio CLOSED sin cambios parciales. `test_withdrawal_notice_failure_rolls_back_and_retry_is_idempotent`
inyecta error real antes de commit, verifica estado ACTIVE/sin aviso, y repite
la retirada comprobando un único aviso.

## Ejecuciones

- Backend: comando Auth/Firestore Emulator del README, proyecto demo
  `demo-swipehome-us4`, resultado **255 tests correctos, 0 omitidos**.
- Frontend modificado: `npm test` (**37 correctos**), `npm run lint` y
  `npm run build`, todos con código de salida 0.
- `manage.py check` y `git diff --check`: correctos.
- No se ejecutó navegador ni dispositivo móvil.

## Suposiciones, correcciones y límites

- `expected_version` es obligatorio para ediciones y cambios de fotos; se
  incrementa en cada actualización. Los documentos antiguos empiezan en versión 1.
- Retirada significa `availability=CLOSED`, no borrar el anuncio ni su historial;
  se ofrece DELETE directo y alias `/retirar`.
- Azure Blob no tiene transacción distribuida con Firestore. Se compensa la
  subida si el commit falla y se concilia si la respuesta se pierde después de
  persistir. Los fallos al borrar blobs retirados o al compensar se registran,
  pero pueden dejar archivos huérfanos. El entorno de pruebas verifica mocks,
  no Azure real.
- Se corrigió el routing que devolvía 405 para PATCH por una ruta DELETE
  demasiado amplia; se consolidó PATCH/DELETE sobre la ruta del anuncio.
- Se corrigieron errores de test al adoptar la precondición de versión, y se
  añadieron rollback/recuperación y avisos idempotentes para la retirada.
- La UI muestra disponibilidad en SellerHome, pero no se verificó visualmente
  en navegador. Las pruebas API de US10.7 mockean validación de identidad/perfil;
  Firestore sí es el emulador local persistente y aislado por colecciones.
- No se usaron credenciales, Firebase o Azure reales ni se desplegó nada.

## Fuera de alcance

- `npm audit`, `pip check`, despliegue, índices remotos y servicios de producción
  no se ejecutaron ni modificaron.
- No se implementó un flujo de formulario de edición visual completo; US10.7
  verifica las APIs y muestra el estado de disponibilidad existente.

## Archivos cambiados

- `backend/accounts/repository.py`
- `backend/config/urls.py`
- `backend/properties/proposal_views.py`
- `backend/properties/test_proposals.py`
- `frontend/src/pages/SellerHome.jsx`
- `backend/README.md`
- `frontend/README.md`
- `Agents mds/backend_context.md`
- `Agents mds/frontend_context.md`
- `Agents mds/us9_backend.md`
- `Agents mds/us10_backend.md`
- `resultado.md`

No se creó ningún commit. Mensajes propuestos:

- `feat(us10.7): añadir edición versionada y retirada de anuncios`
- `test(us10.7): verificar permisos fotos concurrencia y fallos`
- `feat(us10.7): mostrar disponibilidad en mis inmuebles`
- `docs(us10.7): documentar contratos y evidencia por criterio`
