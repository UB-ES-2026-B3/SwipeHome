# US13.6 — verificación de preferencias y avisos de exploración

## Alcance y contratos

El backend usa Django, Firebase Bearer y Firestore. No se añadieron dependencias.
Los endpoints de configuración son privados para BUYER y operan sobre el UID
verificado; no reciben identificadores de cuenta:

| Método y ruta | Comportamiento |
|---|---|
| GET `/api/exploracion/alertas` | Devuelve la configuración propia; sin documento, `{ "enabled": false, "activated_at": null }`. |
| PUT `/api/exploracion/alertas` | Acepta únicamente `{ "enabled": boolean }`; guarda la preferencia y confirma su estado. |
| Evento `PROPERTY_PUBLISHED` | Se crea junto con una publicación nueva. El procesador reintentable evalúa alertas habilitadas y preferencias guardadas. |
| Aviso `PROPERTY_MATCH` | Se crea con un ID determinista en la misma transacción Firestore que el resultado por comprador. |
| GET `/api/inmuebles/{id}/exploracion` | Revalida publicación, disponibilidad ACTIVE, decisión previa y filtros vigentes; no registra una decisión. |

El instante de activación es el valor `SERVER_TIMESTAMP` persistido, no el
`update_time` del documento. Al activar por primera vez o reactivar, el
repositorio relee el valor confirmado después del commit para devolver el
timestamp exacto. Repetir `enabled=true` conserva la activación original;
desactivar la pone a null. Un aviso requiere `activated_at < published_at`.
Los filtros se leen al evaluar cada evento; un resultado ya registrado
(`NOTIFIED` o `SKIPPED`) no se vuelve a evaluar retroactivamente.

## Evidencia por criterio

| Criterio | Prueba y método | Resultado y límites |
|---|---|---|
| CA-01 — Activar, desactivar y reactivar | `FirestoreAlertsTests.test_alert_preferences_transition_is_private_and_persistent`: GET/PUT HTTP Django y lectura posterior en Firestore Emulator; prueba activación inicial, PUT repetido, desactivación, nueva activación y GET. | **Pasa con Firestore Emulator.** Auth/rol de estas solicitudes se simula mediante los parches de identidad de la suite. |
| CA-02 — Aviso para nueva publicación compatible | `test_end_to_end_publication_event_notifies_eligible_buyer_and_skips_retroactive`: publicación con Azure Blob mock, evento Firestore y generación del único `PROPERTY_MATCH`. | **Pasa con Firestore Emulator y mock de Azure Blob.** No prueba Azure real. |
| CA-03 — Excluir incompatibles, inactivos y valorados | `test_each_filter_and_filter_combinations_control_new_publication_notices` cubre cada filtro aislado, combinaciones y configuración vacía; `test_inactive_and_already_decided_properties_do_not_create_notices` cubre PASS e inmueble PAUSED. | **Pasa con Firestore Emulator.** Los fixtures son locales y aislados por colecciones aleatorias. |
| CA-04 — Usar preferencias vigentes solo en eventos futuros | `test_updated_filters_apply_to_future_events_without_revisiting_completed_skip`: un cambio de Girona a Barcelona habilita el siguiente evento, pero no reabre el resultado SKIPPED anterior. | **Pasa con Firestore Emulator.** No se reevalúan eventos ya completados. |
| CA-05 — Abrir desde aviso y revalidar | `test_explorer_listing_detail_returns_200_or_404_for_all_ineligibility_reasons` y `ExplorerListingDetailApiTests`; Chromium `US 13.2 abre el aviso con datos actuales...`. | **Pasa con Firestore Emulator y fixtures de UI.** El navegador usa API/Auth mockeadas; no consulta Firestore directamente. |
| CA-06 — Informar de indisponibilidad y continuar | Las pruebas de detalle cubren 404 para inmueble inexistente, pausado, decidido o fuera de filtros; Chromium cubre aviso no disponible y retry de 503. | **Pasa con Firestore Emulator y fixtures.** No se simuló una caída real de red. |
| CA-07 — Sin duplicados bajo reintentos y concurrencia | `test_processing_failure_is_resumable_without_partial_or_duplicate_notice` inyecta un fallo antes del commit de la transacción y comprueba ausencia parcial, `attempts=1`, recuperación y un aviso; `test_simultaneous_workers_create_one_notice_and_finish_event` sincroniza dos workers concurrentes contra Firestore Emulator. | **Pasa con Firestore Emulator.** La concurrencia usa dos hilos simultáneos en un proceso, no dos procesos de sistema operativo. |
| CA-08 — Configuración y permisos independientes | `test_alert_preferences_transition_is_private_and_persistent` comprueba que otra cuenta recibe el valor predeterminado; `ExplorationAlertsApiTests.test_requires_authentication_and_buyer_role` comprueba 401/403 y que no se consulta ni escribe para otro rol. | **Pasa con Firestore Emulator y Auth/rol simulados en la suite de endpoint.** |
| CA-09 — Persistencia y recuperación | Las pruebas CA-01 y CA-07 releen los documentos Firestore; el test de fallo verifica el estado antes y después del reintento. | **Pasa con Firestore Emulator.** El fallo se inyecta antes del commit; una indisponibilidad real de Firestore o respuesta perdida después de un commit no se simuló. |

Además, `test_editing_and_reactivating_listing_does_not_create_publication_event`
confirma que editar, pausar y reactivar no crean otro `PROPERTY_PUBLISHED`.

## Verificación ejecutada

- Comando backend indicado en `backend/README.md`: **313 tests correctos**, sin
  omisiones, con Firebase Auth y Firestore Emulator locales. Firestore fue la
  persistencia real de estas pruebas; algunas pruebas de contrato sustituyen la
  verificación de identidad por fixtures. Azure Blob se simuló.
- Suite enfocada `properties.test_alerts`: **23/23**.
- Frontend: `npm test` **48/48**, lint correcto y build correcto. Chromium ejecutó
  **11/11** casos `US 13.1` y `US 13.2` relacionados con preferencias y avisos.
  La UI usa fixtures locales de Auth/API; no es una integración de navegador con
  Firestore. El build mantiene el aviso existente de bundle JS superior a 500 kB.
- No se usaron servicios ni credenciales de producción. No se certificó
  hardware móvil ni disponibilidad de índices/servicios remotos.

## S13.7 — recorrido integral desde preferencias hasta exploración

El caso `WorkflowBrowserTests.test_alert_preferences_publication_notification_and_exploration`
usa Chromium contra la aplicación real y Django `LiveServerTestCase`, con Auth y
Firestore Emulator y el Blob Emulator Azurite. El Comprador configura el filtro
desde el explorador, activa avisos con teclado y recarga; tras restablecer
filtros, vuelve a comprobar su estado desde «Mi perfil». La publicación se hace
mediante el endpoint real de US3 con una foto válida; el test ejecuta el
procesador `PROPERTY_PUBLISHED` contra Firestore Emulator de forma controlada y
el navegador abre el `PROPERTY_MATCH` mediante la consulta protegida del
explorador. Se comprueba `NOTIFIED` para el compatible y
`SKIPPED/PREFERENCES_MISMATCH` para el incompatible. El test también cambia y
restablece filtros, desactiva avisos y verifica el estado final de colecciones
aisladas.

| Criterio | Evidencia | Resultado y límites |
|---|---|---|
| CA-01 — Activación y desactivación | E2E: activar desde «Exploración», consultar el mismo estado en «Mi perfil», desactivar y recargar tras ambos cambios. | **Pasa con Auth/Firestore Emulator.** |
| CA-02 — Publicación compatible | E2E: activar, publicar por `POST /api/inmuebles`, procesar `PROPERTY_PUBLISHED` y recibir un `PROPERTY_MATCH`. | **Pasa con backend y Firestore Emulator;** Blob usa Azurite local. |
| CA-03 — Exclusiones | E2E: publicación incompatible no notificada. `test_inactive_and_already_decided_properties_do_not_create_notices` cubre PAUSED y valoraciones previas. | **Pasa con Firestore Emulator.** |
| CA-04 — Preferencias vigentes | E2E: un aviso deja de abrirse tras cambiar filtros; restablecerlos no cambia el estado de alertas. La suite US13.6 verifica filtros vigentes y que un resultado SKIPPED completado no se reabra. | **Pasa con Firestore Emulator.** |
| CA-05 — Abrir desde aviso | E2E: «Ver vivienda» abre la publicación compatible; se confirma que no se registra una decisión al abrir. | **Pasa con navegador real contra API local.** |
| CA-06 — Indisponibilidad | E2E: el cambio de filtro muestra el estado no disponible y permite continuar. `test_explorer_listing_detail_returns_200_or_404_for_all_ineligibility_reasons` verifica 404 para inexistente, pausada, cerrada, valorada y fuera de filtros. | **Pasa con Firestore Emulator y Chromium.** |
| CA-07 — Sin duplicados | E2E comprueba una sola notificación final; `test_processing_failure_is_resumable_without_partial_or_duplicate_notice` y `test_simultaneous_workers_create_one_notice_and_finish_event` inyectan fallo y ejecutan workers concurrentes. | **Pasa con Firestore Emulator.** La concurrencia se simula con dos hilos, no dos procesos del sistema operativo. |
| CA-08 — Independencia y permisos | E2E comprueba que la segunda cuenta conserva configuración vacía; `ExplorationAlertsApiTests.test_requires_authentication_and_buyer_role` comprueba autenticación y rol. | **Pasa con Firestore Emulator;** permisos HTTP aislados se prueban con identidad simulada. |
| CA-09 — Persistencia y recuperación | E2E recarga y verifica la configuración y el procesamiento final de los eventos; el test US13.6 de fallo inspecciona el estado antes/después del reintento. Los casos Chromium US13.1 cubren error de guardado y reintento de carga de alertas. | **Pasa con Firestore Emulator y mocks de UI.** El fallo es inyectado antes del commit, no representa una caída real ni una respuesta perdida. |

El E2E se ejecuta con `python -m qa.run --suite e2e --story 13.7`. El texto
de alertas explica que solo se evalúan publicaciones posteriores a la activación,
que se usan los filtros guardados al procesar y que restablecer filtros no borra
avisos ya recibidos. Chromium valida móvil (390 px), escritorio (1280 px) y
acciones de teclado. No se probó Azure real ni hardware móvil.

