# US10.4–10.7: Gestión de anuncios propios (backend)

Implementación aditiva sobre Django HTTP en Render, Firebase Auth y Firestore Standard.
Reutiliza el stack de US3/US4/US9 sin modificar contratos existentes.

## Identidad y permisos

Todas las rutas requieren `Authorization: Bearer <Firebase ID token>` y rol `SELLER`.
El propietario se revalida contra `listings.seller_uid` dentro de cada transacción.
Los IDs del cuerpo no acreditan identidad ni propiedad.

## Contrato HTTP

| Método | Ruta | Función |
|---|---|---|
| `GET` | `/api/inmuebles/mios` | Consultar publicaciones propias (CA-01, CA-07). |
| `GET` | `/api/inmuebles/{id}/gestion` | Detalle de un anuncio propio para gestionarlo (CA-01, CA-07). |
| `PATCH` | `/api/inmuebles/{id}` | Modificar datos y fotografías con control de versión (CA-02, CA-03, CA-07, CA-08). |
| `POST` | `/api/inmuebles/{id}/pausar` | Pausar un anuncio activo (CA-04). |
| `POST` | `/api/inmuebles/{id}/reactivar` | Reactivar un anuncio pausado (CA-04). |
| `POST` | `/api/inmuebles/{id}/retirar` | Cerrar manualmente el anuncio (CA-05). |

> [!NOTE]
> La ruta `PATCH /api/inmuebles/{id}` acepta `application/json` (solo campos editables) y
> `multipart/form-data` (campos + fotografías nuevas). Para PATCH multipart, Django no
> rellena `request.POST/FILES` automáticamente; la vista usa `MultiPartParser` directamente.

Para ordenar fotografías antiguas y nuevas conjuntamente, el PATCH multipart
acepta `existing_photos` como array JSON de URLs conservadas, `photos` como
archivos nuevos y `photo_order` como array JSON de objetos
`{"type":"existing"|"new","index":N}`. Cada índice se refiere al orden de
su grupo y debe aparecer exactamente una vez. Si no se envía `photo_order`,
se conserva el comportamiento anterior: URLs conservadas seguidas de archivos nuevos.

### Respuesta de listado (`GET /api/inmuebles/mios`)

```json
{
  "items": [{
    "id": "...", "title": "...", "availability": "ACTIVE",
    "closure_reason": null,
    "version": 2,
    "has_pending_proposal": false,
    "can_edit": true, "can_pause": true, "can_reactivate": false, "can_withdraw": true,
    "actions": ["edit", "pause", "withdraw"],
    ...
  }]
}
```

### Control de versión

Toda mutación de un anuncio existente debe enviar `"version": N`. Las escrituras
que cambian el anuncio incrementan `version`; si la versión almacenada no coincide,
se devuelve `409`.

Repetir una transición idéntica con la versión inmediatamente anterior (por ejemplo,
reintentar una pausa tras perder la respuesta) devuelve `200` con el estado persistido.
Las peticiones más antiguas o las transiciones incompatibles devuelven `409`.

## Estados y transiciones

```
ACTIVE  --pausar-->   PAUSED
PAUSED  --reactivar-> ACTIVE
ACTIVE  --retirar-->  CLOSED (closure_reason: WITHDRAWN)
PAUSED  --retirar-->  CLOSED (closure_reason: WITHDRAWN)
CLOSED  → no se reabre desde esta US
```

Motivos de cierre persistidos:
- `WITHDRAWN`: retirada manual por el propietario (esta US).
- `RENTED` / `"Alquiler acordado"`: cierre por selección aceptada (US9).

## Reglas de negocio

- Se puede editar un anuncio ACTIVE o PAUSED.
- Los anuncios CLOSED se devuelven en el listado (solo lectura); editar → 409.
- Mientras existe una propuesta pendiente (`listing_selections.pending_proposal_id`),
  ninguna operación de edición ni cambio de disponibilidad está permitida → 409.
- Pausar impide nuevos swipes (explorador excluye PAUSED/CLOSED); conserva candidatos y matches.
- Reactivar no elimina decisiones anteriores de Compradores.
- Retirar genera avisos `LISTING_CLOSED` para candidatos PENDING y CONFIRMED (US7).
  Los avisos usan el mensaje "La vivienda ya no está disponible: Retirada por el propietario."
- Ninguna edición puede dejar el anuncio sin al menos una fotografía válida.
- No se permite cambiar `id` ni `seller_uid` (propietario) en el body.
- La edición de fotos conserva las URLs existentes indicadas en `existing_photos` / `retained_photos`
  y añade las nuevas subidas. Las retiradas se registran en `photo_cleanup` dentro
  de la transacción que cambia las referencias. El comando
  `manage.py process_photo_cleanup --limit 100` reintenta eliminaciones y consulta
  Firestore antes de borrar, para no eliminar una foto aún referenciada.

## Persistencia

Campos nuevos en `listings`:
- `availability` (string): `"ACTIVE"` | `"PAUSED"` | `"CLOSED"`.
- `closure_reason` (string | null): `"WITHDRAWN"` | `"Alquiler acordado"` / `null`.
- `version` (int, empieza en 1): incrementa en cada escritura exitosa.
- `updated_at` (timestamp): fecha de la última modificación.

Los documentos existentes sin `availability` siguen siendo válidos:
`listing_availability(data)` devuelve `"ACTIVE"` si `published` es `True`, `"PAUSED"` si no.
Los documentos sin `version` se tratan como versión `1`.

La función `create_listing` ya establece `availability="ACTIVE"`, `version=1` y `updated_at`
en los anuncios nuevos.

## Respuestas de error

- `400`: datos inválidos, fotografía sin formato correcto, intento de cambiar id/propietario.
- `401`: token ausente, inválido o revocado.
- `403`: rol distinto de SELLER.
- `404`: recurso inexistente o ajeno.
- `409`: estado incompatible (cerrado, pendiente, versión desactualizada).
- `500`: error interno, sin detalles sensibles.

## Tests implementados

**ManagementHttpTests** (sin servicios externos, siempre pasan):
- `test_authentication_and_role_requirements`: 401 sin sesión, 403 con rol incorrecto para los 6 endpoints.
- `test_invalid_document_ids_and_not_found`: IDs inválidos → 404; recurso ajeno → 404.
- `test_patch_validation_cannot_change_id_or_owner`: 400 al intentar cambiar `id` o `seller_uid`/`owner`/`propietario`.
- `test_patch_validation_photos_and_version`: fotos vacías → 400; versión inválida → 400; VersionConflict → 409; RuntimeError → 500 sin secretos.
- `test_patch_rejects_invalid_values_for_every_editable_field` y
  `test_transition_rejects_non_positive_and_non_integer_versions`: 400 sin persistencia.
- `test_blob_name_validation_rejects_external_hosts`: referencias de otros hosts no se convierten en nombres de blobs locales.

**ManagementFirestoreTests** (requieren `FIRESTORE_EMULATOR_HOST`):
- `test_ca01_my_listings_query_isolation_and_actions`: listado, aislamiento de propietarios, detalle, acciones correctas, 404 por propietario ajeno.
- `test_ca02_ca03_edit_listing_data_and_photos`: edición de datos, retiro de foto, persistencia, foto ajena → 400, versión desactualizada → 409.
- `test_ca04_pause_and_reactivate`: pausa, idempotencia, exclusión del explorador, swipe bloqueado (409), reactivación, idempotencia, visibilidad restaurada.
- `test_ca05_withdraw_listing_and_notifications`: retirada, idempotencia, reapertura bloqueada (409), pausa bloqueada (409), edición bloqueada (409), avisos correctos, historial conservado.
- `test_ca06_pending_selection_proposal_blocks_edition_and_availability`: propuesta pendiente bloquea edición, pausa y retirada (409); respuesta de gestión marca `has_pending_proposal: true`, `can_edit: false`, `actions: []`.
- `test_ca09_multipart_photo_edition_and_cleanup`: edición multipart PATCH con foto nueva + foto existente conservada; versión incrementada; URLs en la respuesta.
- `test_invalid_multipart_photo_preserves_existing_listing`: archivo inválido → 400 y documento/versión intactos.
- `test_concurrent_edits_with_same_version_do_not_overwrite_silently` y
  `test_edit_response_keeps_its_version_if_a_later_edit_commits`:
  Firestore confirma la concurrencia y la respuesta sigue identificando su
  escritura; `test_selection_acceptance_races_safely_with_edit_and_withdrawal`
  comprueba bloqueos con barreras de hilos.
- `test_blob_lookup_failure_cleans_prior_upload_and_preserves_listing`,
  `test_firestore_write_failure_cleans_unreferenced_upload`,
  `test_uncertain_commit_keeps_uploaded_photo_if_firestore_references_it` y
  `test_removed_photo_cleanup_is_durable_and_retryable`: fallos inyectados,
  conservación de referencias y reintento de limpieza.

## Verificación US10.7

| Criterio | Evidencia automatizada | Resultado y límite |
|---|---|---|
| CA-01 | `test_ca01_my_listings_query_isolation_and_actions` | Pasa con Firestore Emulator; perfil/token Firebase simulados en estas pruebas. |
| CA-02 | `test_ca02_ca03_edit_listing_data_and_photos` | Pasa con Firestore Emulator: campos editables guardados y reconsultados. |
| CA-03 | `test_ca02_ca03_edit_listing_data_and_photos`, `test_ca09_multipart_photo_edition_and_cleanup`, `test_invalid_multipart_photo_preserves_existing_listing`, `test_edit_http_saves_interleaved_photos`; E2E Azurite de US10.8 | Pasa con Firestore Emulator, Azure Blob mock y Azurite local: orden combinado, conservación, alta, retirada, archivo inválido, rechazo sin fotos y eliminación efectiva del blob. Azure real no probado. |
| CA-04 | `test_ca04_pause_and_reactivate` | Pasa con Firestore Emulator; exploración, filtros, decisión previa y reintentos comprobados. |
| CA-05 | `test_ca05_withdraw_listing_and_notifications` | Pasa con Firestore Emulator; cierre, historial, tarjeta antigua y exactamente dos avisos tras reintento. |
| CA-06 | `test_ca06_pending_selection_proposal_blocks_edition_and_availability`, `test_selection_acceptance_races_safely_with_edit_and_withdrawal` | Pasa con Firestore Emulator; pendiente/aceptada y carrera simultánea de aceptación, edición y retirada. |
| CA-07 | `test_ca01_my_listings_query_isolation_and_actions` | Pasa con Firestore Emulator; vendedor ajeno obtiene 404 al consultar o editar. Autenticación se simula. |
| CA-08 | `test_patch_rejects_invalid_values_for_every_editable_field`, `test_concurrent_edits_with_same_version_do_not_overwrite_silently`, `test_edit_response_keeps_its_version_if_a_later_edit_commits` | Pasa; campos inválidos devuelven 400, una de dos escrituras simultáneas con v1 obtiene 409 y una respuesta concurrente conserva la versión propia. |
| CA-09 | Fallos inyectados en `test_blob_lookup_failure_cleans_prior_upload_and_preserves_listing`, `test_firestore_write_failure_cleans_unreferenced_upload`, `test_uncertain_commit_keeps_uploaded_photo_if_firestore_references_it`, `test_removed_photo_cleanup_is_durable_and_retryable`; E2E Azurite verifica blob ausente y cola procesada. | Pasa con Firestore Emulator, Azure mock y Azurite local. No se simularon caída abrupta, corte de red a Firestore ni Azure real. |

La ejecución única de `python -m qa.run --suite all` encontró 286 tests
unitarios Django (188 pasaron, 98 omitidos sin emuladores), 24/24 componentes,
290/290 integración y 9/9 E2E; `npm test` pasó 39/39. `npm run lint` y
`npm run build` también pasaron. El resumen por suite y el detalle del E2E
están en [resultado.md](../resultado.md).

La corrección mínima de backend hace que `_blob_name_for_url` extraiga el
prefijo completo del contenedor desde `container.url`, en vez de asumir que
`/<container>/` empieza en la raíz. El endpoint de Azurite incorpora
`/<account>/`; se omitía el borrado y la cola se marcaba procesada porque no se
trataba el nombre nulo como fallo. Ahora el test
`test_blob_name_validation_supports_azurite_account_path` verifica la ruta
Azurite, y `test_seller_edits_photos_and_coordinates_lifecycle_with_buyers`
comprueba en Azurite que el blob se eliminó y la cola queda coherente.

La URL de Azure Blob Storage usa host y ruta del contenedor configurados, de
modo que la extracción mantiene compatibilidad por estructura; no se probó
Azure real. Las pruebas usan colecciones Firestore con prefijos aleatorios y
Auth/Firestore Emulator/Azurite local, sin credenciales ni servicios de
producción. Resultados finales en [resultado.md](../resultado.md).

## Regresión de navegador relacionada US10.8

La regresión E2E fallaba antes del fix porque Azurite incluye el prefijo de
cuenta. Después del cambio, el mismo E2E confirma que el nombre retirado no está
en el listado de blobs y que la cola contiene un único registro con
`processed=true`, `attempts=0`.

En UI, `BuyerHome` renderizaba el mensaje 409 dentro de la tarjeta retirada.
Ahora el alert se coloca en el explorador, fuera de la tarjeta; componente y E2E
confirman su visibilidad posterior al refresco y ausencia de un nuevo swipe.
El harness libera también cada contexto Chromium al terminar y el recorrido
reutiliza la pestaña Seller al cambiar a viewport desktop.
