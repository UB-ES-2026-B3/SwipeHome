# US10.7: verificación de anuncios, permisos y fotografías

## Alcance e implementación

US10.7 verifica edición, pausa/reactivación, retirada, conservación de fotos,
concurrencia y coordinación con la selección US9 en Django + Firebase Auth +
Firestore. No se toca el frontend salvo mostrar en «Mis inmuebles» el estado
que el endpoint ya entrega. No hay migración ORM.

Todas las rutas de gestión requieren SELLER. La identidad procede del Bearer
verificado; cada mutación comprueba en transacción que el UID sea
`listings.seller_uid`. El GET lista únicamente anuncios propios e incluye
disponibilidad y `edit_version` (por defecto 1 para documentos antiguos).

| Método | Ruta | Contrato |
|---|---|---|
| GET | `/api/inmuebles` | Anuncios publicados propios; disponibilidad y versión. |
| PATCH | `/api/inmuebles/{id}` | Campos US3 completos, `expected_version` entero obligatorio. `photos` opcional solo permite reordenar/retirar URLs ya guardadas. |
| POST | `/api/inmuebles/{id}/fotografias` | Multipart: `expected_version`, `keep` opcional (array JSON ordenado de URLs que se mantienen) y `photos` opcional (archivos válidos). |
| PUT | `/api/inmuebles/{id}/disponibilidad` | `{ "availability": "ACTIVE"|"PAUSED" }`; transacción incrementa versión. |
| DELETE | `/api/inmuebles/{id}` o `/retirar` | Cierre idempotente por vendedor, conserva datos/historial. |

Las fotos finales deben contener entre una y diez imágenes. Las nuevas pasan
la validación JPEG/PNG/WebP existente. Se suben antes de editar Firestore; un
fallo confirmado compensa borrando los blobs recién subidos. Si se pierde la
respuesta tras guardar, una lectura de conciliación evita borrar blobs a los
que ya apunta el anuncio. Las fotos retiradas se eliminan después del commit.
Fallos de borrado/compensación se registran; Azure y Firestore no tienen
transacción distribuida, por lo que un fallo de Storage puede dejar un blob
huérfano. No se promete eliminación remota atómica.

Las ediciones y fotos requieren `expected_version`. Cada guardado incrementa
la versión dentro de la transacción; si otra edición ganó primero, devuelve
409 sin sobrescribirla. Propuesta pendiente o selección definitiva bloquean
edición, disponibilidad y retirada. La retirada compite transaccionalmente
con intereses/confirmaciones, cierra el anuncio y genera avisos idempotentes a
las candidaturas PENDING/CONFIRMED. Pausa y cierre excluyen el anuncio del
explorador; el endpoint de intereses vuelve a comprobar el estado, aunque la
tarjeta sea antigua.

## Evidencia por criterio de aceptación

| Criterio | Prueba / comprobación | Resultado |
|---|---|---|
| CA-01 Consulta propia y disponibilidad | `ProposalFirestoreTests.test_edit_validation_photos_versions_pause_reactivation_and_withdrawal`: GET Seller propio/tercero; Firestore Emulator. `SellerHome` muestra estado y motivo de cierre; `npm run build`/lint. | Pasa con mocks de identidad; sin navegador. |
| CA-02 Edición y persistencia | La prueba anterior actualiza todos los campos, consulta con cliente nuevo y comprueba versión/valores persistidos. | Pasa con mocks de identidad; Firestore Emulator. |
| CA-03 Fotos | `test_edit_validation_photos_versions_pause_reactivation_and_withdrawal` verifica orden y mínimo; `test_photo_replacement_removal_failure_cleanup_and_invalid_upload` añade/retira, valida formato y guarda. Azure simulado. | Pasa con mocks. |
| CA-04 Pausa/reactivación | La prueba de gestión verifica exclusión del explorador, rechazo de interés mientras PAUSED y reaparición tras reactivar. | Pasa con mocks de identidad; Firestore Emulator. |
| CA-05 Retirada e historial | La prueba de gestión confirma CLOSED, historial de match persistido, rechazo de nuevo interés y aviso único tras reintento. | Pasa con mocks de identidad; Firestore Emulator. |
| CA-06 Propuesta pendiente/selección definitiva | `test_http_creation_resolution_codes_and_mutation_lock`, `test_reject_cancel_and_paused_release_lock` y `test_selection_edit_and_withdraw_race_preserves_atomic_closure`. | Pasa con mocks de identidad; Firestore Emulator. |
| CA-07 Propiedad/permisos | La prueba de gestión comprueba GET vacío para otro SELLER y 404 al editar/retirar anuncio ajeno; las pruebas US9 verifican Bearer/roles. | Pasa con mocks de identidad; Firestore Emulator. |
| CA-08 Validación y conflictos | Prueba de gestión valida cada campo editable inválido; `test_two_concurrent_edits_with_same_version_do_not_overwrite` inicia dos hilos simultáneos con la misma versión y comprueba un solo ganador; `test_edit_and_withdraw_race_keeps_one_consistent_final_state`. | Pasa con mocks de identidad; concurrencia real contra Firestore Emulator. |
| CA-09 Persistencia y fallos | Lectura con cliente nuevo; `test_photo_replacement_removal_failure_cleanup_and_invalid_upload` fuerza fallo antes del commit y pérdida de respuesta tras commit, comprueba los datos/blobs finales y retry; `test_withdrawal_notice_failure_rolls_back_and_retry_is_idempotent` inspecciona el estado final tras rollback. | Pasa con mocks de Storage e inyección de fallos; Firestore Emulator. |

Resultado final: **255 tests backend correctos, sin omisiones**, con Auth y
Firestore Emulator. `manage.py check` y `git diff --check` pasan. Frontend:
**37 tests correctos**, `npm run lint` y `npm run build` correctos. No se
ejecutó una prueba visual de navegador; `SellerHome` se verificó por
compilación/lint y revisión del cambio, no por render observado. Las pruebas
centradas en propuestas mockean verificación/perfil y prueban Firestore real
emulado. Azure Blob se simula; no se usó cuenta, credencial ni servicio real.

Comando del conjunto:

```powershell
npx.cmd --yes --package firebase-tools@15.34.1 firebase emulators:exec --project demo-swipehome-us4 --only auth,firestore --config tests/firebase.json ".venv\Scripts\python.exe -B manage.py test accounts properties --verbosity 2"
```

La matriz de entrega está en [resultado.md](../resultado.md) y el
[README backend](../backend/README.md).
