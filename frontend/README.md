# Frontend de SwipeHome

React + Vite. La autenticación usa el SDK de Firebase Auth en el navegador; el
perfil del usuario lo da el backend Django (`GET /api/auth/me` con el ID token).
Contrato y reglas en la
[especificación de la migración](<../Agents mds/firebase_auth_migration.md>) (§3 y §7).

## Configuración

Copia `.env.example` a `.env.local` (ignorado por Git) y rellena los valores
`VITE_FIREBASE_*`. Están en la consola de Firebase → Configuración del proyecto →
General → Tus apps. No son secretos.

Para que Auth use un emulador local en lugar de Firebase real, establece también
`VITE_FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099`. Si la variable está vacía, el
SDK no se conecta al emulador. Usa un proyecto demo (por ejemplo,
`VITE_FIREBASE_PROJECT_ID=demo-swipehome-us3-8`) y no configures una cuenta de
servicio para la prueba frontend.

```powershell
npm install
npm run dev
```

## Backend al que apunta

Vite reenvía `/api/*` al backend desde su propio servidor, así que no hace falta
CORS.

- **Por defecto:** el Django local en `http://127.0.0.1:8000` (ver `backend/README.md`).
- **El backend desplegado en Render**, sin arrancar Django en local:

  ```powershell
  $env:VITE_API_TARGET = 'https://<servicio>.onrender.com'
  npm run dev
  ```

  `VITE_API_TARGET` se lee de la terminal, no de `.env.local`. Si Render estaba
  dormido, la primera carga tarda ~1 minuto y aparece el aviso "El servidor está
  despertando": es lo esperado.

## Comprobar la sesión en el navegador

Para ver que la sesión es de Firebase y no de cookies hacen falta las DevTools
(F12) de **Edge, Chrome o Firefox**. El navegador DuckDuckGo no tiene DevTools.

- **Network** → petición a `/api/auth/me`: lleva `Authorization: Bearer ...` y no hay
  cookies `sessionid` ni `csrftoken`.
- **Application** (Storage en Firefox): la sesión está en IndexedDB
  (`firebaseLocalStorageDb`); no hay cookies.

## Comprobaciones

```powershell
npm run lint
npm run build
```

Son las mismas que ejecuta el CI.

## Publicación de inmuebles (US3-8)

El vendedor también puede consultar `/vendedor/inmuebles` desde «Mis inmuebles».
La lista muestra los estados y motivos de cierre, permite filtrar y pagina en el
navegador los resultados de `GET /api/inmuebles/mios`. La edición reutiliza el
formulario de publicación y permite conservar, añadir, retirar y ordenar fotos.
Guardar envía la versión y el orden de las fotos; cancelar no modifica el
anuncio. Una propuesta pendiente o un anuncio cerrado bloquean su edición.
Si el servidor devuelve un conflicto, el formulario conserva los cambios y
permite consultar la versión actual sin reemplazarlos ni guardar automáticamente.
Pausar, reactivar y retirar muestran el resultado confirmado; retirar exige
confirmación e informa de que el historial se conserva. La API sigue usando
el token Firebase Bearer del proyecto, sin sesión por cookies ni token CSRF Django.

El vendedor abre `/publicar` desde «Publicar» en su inicio. La ruta exige rol
`SELLER`; a un `BUYER` se le redirige a su inicio. El formulario envía los campos
y las fotografías con `FormData` a `POST /api/inmuebles`, autenticando con el ID
token Firebase y dejando que el navegador genere el `Content-Type` multipart.
Se aceptan JPEG/PNG/WebP reales, hasta 10 fotos de 5 MiB cada una. Los errores
de campo o de foto evitan la solicitud; los errores de red/servidor conservan
los datos para reintentar.

`npm test` (18 pruebas) cubre validación y construcción del multipart. En la comprobación de
navegador de US3-8, Firebase Auth Emulator gestiona la sesión y las respuestas
de `POST /api/inmuebles` se interceptan. El backend usa Firestore Emulator en
sus pruebas de integración y mocks para Azure Blob; el recorrido de navegador
no prueba persistencia real en Firestore ni subida real a Azure. Los resultados
detallados están en
[README backend](../backend/README.md) y [project_context.md](../Agents%20mds/project_context.md).

## Exploración y decisiones (US4.10)

Los compradores pueden activar o desactivar los avisos de nuevas viviendas
desde los filtros del explorador o las preferencias de «Mi perfil». La opción
se guarda por separado de los filtros mediante `/api/exploracion/alertas`;
los avisos utilizan los filtros guardados, no los cambios aún sin aplicar.
Desde una notificación de vivienda compatible se consulta de nuevo
`GET /api/inmuebles/{id}/exploracion` antes de mostrar la tarjeta. Abrirla no
registra ninguna decisión; si ya no está disponible, se puede seguir explorando.

BuyerHome consulta `GET /api/inmuebles/explorar?limit=20&cursor=...` y envía
decisiones a `POST /api/inmuebles/{id}/decision` con solo
`{"decision":"LIKE"|"PASS"}`. Conserva el cursor al vaciar cada página; cambia
de foto sin decidir, ignora el desplazamiento vertical, permite gesto
horizontal y flechas izquierda/derecha, y confirma únicamente respuestas cuya
decisión y match corresponden al inmueble. LIKE muestra confirmación sin
navegar a US5; PASS no muestra un match. Errores de carga/decisión conservan la
vivienda y permiten reintentar; el servidor garantiza idempotencia. Una sesión
expirada cierra el acceso y devuelve al usuario a la pantalla pública.

Verificación registrada el 10 de noviembre de 2026:

| Comprobación | Método | Resultado y límite |
|---|---|---|
| Campos, fotos múltiples, galería y no decidir al cambiar foto/desplazarse verticalmente | Navegador instrumentado con Auth Emulator y respuestas API interceptadas | Pasa con mocks; no descargó imágenes de Azure. |
| Botón LIKE, doble clic, respuesta temporal y reintento | Browser automation con 503 simulado después de persistir en el fixture; reintento 200 | Pasa con mocks: un match/aviso en fixture; idempotencia real probada aparte en Firestore Emulator. |
| PASS con teclado; gesto horizontal | Flecha izquierda y eventos pointer automatizados | Pasa con mocks; no se probó un dispositivo táctil físico. |
| Recarga, exclusión, pantalla vacía, fallo de carga y sesión expirada | Auth Emulator con perfil/API interceptados; respuestas 500 y 401 simuladas | Pasa con mocks. |
| Responsive | Viewport 1280×900 y 390×844; tarjeta móvil de 343 px | Pasa en navegador de escritorio emulado, no equivale a certificación en dispositivos físicos. |
| Publicación US3, persistencia, notificación, re-login y segundo Comprador | `test_published_multi_photo_listings_survive_full_buyer_flow` con Auth/Firestore Emulator y Azure Blob mock | Pasa con emuladores; Firestore/Azure de producción no verificados. |

`npm test`: 20 tests pasan. `npm run lint` y `npm run build` finalizan; lint
mantiene advertencias existentes. El test de API cubre también el rechazo de
red de `decideProperty`; no se forzó una desconexión física del navegador.

## Notificaciones (US 7.4)

`/notificaciones` está protegida para BUYER y SELLER. Ambos roles consultan
`GET /api/notificaciones` con el ID token Firebase; el backend deriva el
destinatario del token/perfil, ignora cualquier identidad proporcionada por el
cliente y filtra sus propios avisos. La pantalla consume `items/next_cursor`,
conserva los avisos al fallar una actualización, permite reintentar, evita
duplicados al paginar y presenta mensaje y fecha/hora local. En vacío muestra
un estado vacío; fallo inicial y fallo de refresco se distinguen.

Verificación US7.4: `npm test` pasa 25 pruebas, incluida la petición autenticada
de avisos, cursor, `no-store`, ausencia de usuario, error HTTP y error de red.
Lint y build finalizan; persisten avisos ya existentes (Fast Refresh, efecto
de carga y una importación no utilizada en `App.jsx`). En navegador, Auth
Emulator gestionó la sesión y la API se interceptó: se observó el indicador de
carga con la petición retenida; se inyectó un 500 inicial y se reintentó con
éxito; se paginó una respuesta solapada sin duplicados; un 503 al actualizar
conservó los avisos y el retry incorporó uno nuevo; se verificaron mensaje,
fecha/hora local y estado vacío. No hubo desbordamiento horizontal en
1280×900 ni 390×844. Es responsive emulado en escritorio, no una prueba en
hardware móvil ni persistencia real de UI en Firestore.

No hay en este árbol implementación de confirmación US5 ni un escritor de
avisos destinados al Comprador. Se puede consultar un aviso BUYER previamente
persistido, pero su creación por US5 queda no verificada. La persistencia del
aviso de interés al SELLER sí se comprobó con Auth/Firestore Emulator en
backend, incluyendo cierre y nuevo inicio de sesión.

## Mensajes (US11.1-8)

Compradores y Vendedores autenticados acceden a `/conversaciones` desde la
navegación principal. Los matches confirmados muestran «Enviar mensaje», que
abre o recupera la conversación antes de navegar a `/conversaciones/{id}`. El
listado pagina con cursor y muestra interlocutor, vivienda, último mensaje y
fecha. En el chat se consultan páginas de historial, se envían mensajes con un
identificador de cliente estable para reintentos y se consultan novedades cada
cinco segundos solo mientras la pestaña está visible. Las llamadas usan el ID
token Firebase y respuestas privadas `no-store`; la autorización definitiva
la aplica el backend.

### Verificación US11.8 — recorrido del chat

Los tests de navegador instrumentado montan la SPA real en Chromium y sustituyen
Auth/API por fixtures locales. Cubren acceso desde match, listado de ambos
roles, envío/respuesta, polling real de cinco segundos, paginación anterior,
estados de envío, retry tras desconexión simulada, enlace de notificación,
respuesta 404 de permisos, cambio de chat, logout/re-login de Buyer y Seller,
expiración de sesión, contenido HTML mostrado como texto, teclado y viewports
390×844 y 1280×900. La prueba de logout retiene una petición de polling,
comprueba su `AbortSignal` y que no se inicien más consultas después de cerrar
sesión. Estas pruebas no conectan el navegador a Firebase/Firestore ni al
backend real.

| CA | Evidencia | Resultado y límite |
|---|---|---|
| CA-01 | `US 11.8 comprador abre el chat desde un match y el contenido HTML se presenta como texto` | **Pasa con mocks:** match confirmado abre la conversación devuelta por API. |
| CA-02 | `US 11.8 vendedor consulta el chat, carga historial anterior y responde con teclado`; logout/re-login de ambos roles | **Pasa con mocks:** muestra interlocutor, vivienda y conversación propia; no es una consulta de UI a Firestore. |
| CA-03 | `US 11.8 vendedor consulta el chat...` | **Pasa con mocks:** el envío válido se muestra como confirmado. |
| CA-04 | `US 11.8 recibe mensajes nuevos por actualización periódica sin perder los recientes` | **Pasa con mocks:** el sondeo de cinco segundos incorpora novedades y conserva el historial cargado. No prueba push. |
| CA-05 | `US 11.8 vendedor consulta el chat...`; `US 11.8 cerrar sesión limpia el chat...` | **Pasa con mocks:** cursor anterior conserva mensajes recientes y Buyer/Seller recuperan el chat tras re-login. La persistencia real ya fue comprobada por las pruebas backend de US11.7 con emuladores; no se repitieron aquí. |
| CA-06 | `US 11.8 el enlace de notificación abre la conversación indicada y respeta el 404 de permisos` | **Pasa con mocks:** el detalle 404 no revela historial; las pruebas backend US11.7 verifican autorización con Auth/Firestore Emulator. |
| CA-07 | `US 11.8 comprador abre el chat...`; pruebas de contrato backend US11.7 | **Pasa con mocks/emuladores:** UI deshabilita enviar vacío o >2000 caracteres; los tipos inválidos y respuesta 400 se cubren en backend. |
| CA-08 | `US 11.8 el enlace de notificación...`; pruebas de avisos US11.7 | **Pasa con mocks/emuladores:** aviso abre el ID de conversación indicado; idempotencia y ausencia de duplicados se verificaron en Firestore Emulator en US11.7. |
| CA-09 | `US 11.8 cambiar de chat aborta la carga anterior y no mezcla los mensajes`; `US 11.8 recibe mensajes nuevos...` | **Pasa con mocks:** IDs/rutas aislados y secuencias en orden; separación persistente entre viviendas se verificó en backend US11.7. |
| CA-10 | `US 11.8 conserva el texto y el identificador de cliente al reintentar un envío fallido`; `US 11.8 cerrar sesión limpia el chat...` | **Pasa con fallo de red simulado:** conserva texto/UUID al retry, evita duplicado visual y cancela el polling al logout. No simula una caída de red física. |

Verificación final: `node --test component/flows.spec.mjs` **32/32**;
`npm test` **42/42**; `npm run lint` y `npm run build` pasan. Para repetir
los flujos de Chromium desde `frontend/`, establecer antes el ejecutable local:

```powershell
$env:SWIPEHOME_E2E_CHROME = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node --test component/flows.spec.mjs
npm test
npm run lint
npm run build
```

El responsive y teclado se comprobaron en Chrome de escritorio con viewports
emulados, no en hardware móvil. No se usaron servicios ni credenciales de
producción. La validación backend de US11.7 está registrada en
[README backend](../backend/README.md) y [resultado.md](../resultado.md).

## Integración US6

`api/auth.js` ofrece `updateProfile`, `changePassword` y logout con revocación
en servidor antes de limpiar el SDK. Contrato y límites:
[US6 backend](<../Agents mds/us6_backend.md>).
El consumidor debe tratar `reauthentication_required` como cambio guardado con
necesidad de iniciar sesión de nuevo. Ejecutar `npm test` para los tests Node
del cliente de API, además de `npm run lint` y `npm run build`.

### Verificación US 6.8 — perfil y sesión

`npm test` pasa **22 tests**; `npm run lint` y `npm run build` finalizan. Lint
mantiene advertencias en archivos del proyecto, incluidas advertencias
preexistentes.

Con Auth Emulator y respuestas de `/api/auth/me`, contraseña y logout
interceptadas en navegador se comprobó: visualización de perfil/rol; validación
de nombre sin solicitud; conservación de valores ante 500 y retry exitoso;
recarga con perfil actualizado en fixture; error de contraseña; confirmación
de cambio; y logout que conserva la sesión ante 500 y permite reintentar hasta
204, regresar a `/` y bloquear `/mi-perfil`. Esto es verificación de interfaz
con mocks, no persistencia del navegador en Firestore.

La continuidad de token, persistencia de nombre/email y contraseña, carrera
con email duplicado y revocación del Bearer anterior están probadas aparte en
Auth/Firestore Emulators desde el backend. No se conectó Firebase de producción.

### Verificación US 6.9 — recorrido de perfil y logout

En navegador, Auth Emulator gestionó el inicio de sesión de cuentas sintéticas
Buyer y Seller; `/api/auth/me`, cambios de perfil, contraseña y logout se
interceptaron con fixtures. Se comprobó:

| Recorrido | Evidencia y resultado |
|---|---|
| Ambos roles y datos | Login con Buyer y Seller; ambos abrieron `/mi-perfil` y vieron nombre/email/rol esperados. **Pasa con mocks de API.** |
| Edición, cancelar, validar y guardar | Cancelar restableció el valor original; nombre inválido mostró error sin PATCH; duplicado 409 mostró el mensaje. Guardar con Enter confirmó el cambio. **Pasa con mocks.** |
| Carga y repetición | PATCH retenido mostró «Guardando…» y deshabilitó el botón; un segundo click programático no generó otra petición (1 PATCH). **Pasa con mock retenido.** |
| Persistencia visual | Tras guardar, recarga volvió a mostrar el valor actualizado del fixture. **Pasa con mocks; no es persistencia Firestore del navegador.** |
| Contraseña | Confirmación distinta fue rechazada sin petición; error de contraseña actual visible; éxito limpió los campos y conservó la sesión. Inputs observados como `type=password`. **Pasa con mocks.** |
| Logout, reintento y rutas | Con cambios sin guardar, el primer logout 500 mostró aviso y no envió PATCH; acción «Reintentar cierre de sesión» con 204 limpió Auth y llevó a `/`. Atrás y URL `/mi-perfil` quedaron protegidas; login volvió a funcionar. **Pasa con Auth Emulator y API interceptada.** |
| Viewports y teclado | Buyer en 390×844 y Seller en 1280×900; guardado por Enter en ambos formularios. **Pasa en navegador de escritorio emulado; no certifica hardware móvil.** |

El backend de US6.8 ya verificó aparte persistencia, duplicados concurrentes,
cambio de contraseña y revocación con Auth/Firestore Emulator. No se desplegó
Firebase ni se probó en producción en esta US.

## US12.6 — recorrido de presentación desde la interfaz

El GET propio devuelve `uid` y el de terceros devuelve `id`. El explorador
muestra el nombre recibido en `seller_name` y su inicial. Si falta el nombre,
indica «Nombre no disponible». Con `seller_has_photo` descarga la imagen
mediante Bearer y una URL de objeto local. Solo solicita la presentación
completa al abrir el diálogo con `seller_id`.

Para repetir el recorrido integrado con el entorno QA de Auth y Firestore
y `SWIPEHOME_E2E_CHROME`, ejecutar desde backend
`python manage.py test properties.workflow_e2e.WorkflowBrowserTests.test_presentation_and_explorer`.
El caso comprueba la edición del vendedor, dos tarjetas y el perfil del comprador.

`/mi-perfil` carga y edita la bio de BUYER y SELLER, permite cancelar un borrador
y ofrece reintento para la carga fallida. Las fotos se validan por tamaño, tipo
y firma, se previsualizan, se pueden cancelar, subir, sustituir y eliminar.
Las presentaciones de terceros se abren desde exploración, matches, candidaturas,
propuestas y conversación. El diálogo admite Escape y representa la bio como
texto, no como HTML.

| CA | Prueba y método | Resultado y límite |
|---|---|---|
| CA-01 — Presentación propia | `US 12.6 Comprador recupera su perfil...` y `US 12.6 Vendedor valida...`: ambos roles consultan/guardan; se cancela un borrador y se comprueba el máximo de 1000 caracteres. | **Pasa con mocks:** UI y llamadas API locales; no es persistencia remota. |
| CA-02 — Fotografía propia | Tests Buyer y Seller: selección/preview, añadir, persistir fixture al recargar; test Seller además cancela selección, sustituye y elimina en 390×844. | **Pasa con mocks:** archivos creados en Chromium y API simulada; no sube a Azure. |
| CA-03 — Consulta relacionada | `US 13.5 abrir una vivienda...`; pruebas US12.6 desde matches BUYER, candidaturas SELLER, propuestas y conversación. | **Pasa con mocks:** se consultan y presentan nombre, rol y bio en los puntos cubiertos. La autorización del servidor se reutiliza de US12.5, verificada con Auth/Firestore Emulator. |
| CA-04 — Privacidad y permisos | Diálogo de perfil relacionado y logout; `test_authentication_scope_and_live_revocation` y `test_own_profile_legacy_validation_and_new_session` de US12.5. | **Pasa con emuladores + mocks:** backend verifica autorización y propietario; la UI solo se probó con relaciones permitidas, no se inyectó un UID ajeno manualmente. |
| CA-05 — Campos opcionales | Test de matches muestra la presentación vacía predeterminada; test de perfil Seller parte sin bio ni fotografía. US12.5 verifica cuentas Firestore antiguas. | **Pasa con mocks/emulador:** presentación vacía en UI y compatibilidad backend; servicios reales no probados. |
| CA-06 — Validaciones | Tests US12.6: bio exacta de 1000 y exceso de 1001; archivo MIME no admitido, firma PNG falsa, tamaño exacto de 5 MiB y exceso. US12.5 cubre validación HTTP con imágenes/bytes reales de fixture. | **Pasa con mocks/emulador:** navegador valida fixtures locales; backend valida con Auth/Firestore Emulator y mock Azure. |
| CA-07 — Persistencia y errores | Test Buyer simula GET 503 y reintento, PATCH 503 conservando el texto, recarga completa con bio fixture persistida y logout sin datos privados visibles. US12.5 verifica persistencia/rollback en Firestore Emulator. | **Pasa con mocks/emulador:** recarga UI persiste en el adaptador local del harness, no en Firestore desde el navegador; logout comprueba desmontaje y ausencia en DOM, no inspecciona el heap. |

Verificación final: `node --test component/flows.spec.mjs` **40/40**;
`npm test` **46/46**; `npm run lint` limpio; `npm run build` correcto. El build
mantiene el aviso existente de chunk JavaScript superior a 500 kB. Chromium usa
fixtures locales para Auth y APIs; no conecta la UI a servicios reales. Los
viewports 390×844 y 1280×900 se emularon en navegador de escritorio, no son una
certificación de hardware móvil. Repetir desde `frontend/`:

```powershell
$env:SWIPEHOME_E2E_CHROME = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node --test component/flows.spec.mjs
npm test
npm run lint
npm run build
```

Contratos, permisos, persistencia real local y fallos del backend están
documentados en [US12 backend](../Agents%20mds/us12_backend.md); la verificación
de interfaz no repitió los 305 tests backend de US12.5.

## Verificación US10.8 — recorrido de gestión de inmuebles

El recorrido de Chromium abre las páginas reales de la SPA con el transporte de
Auth/API sustituido por fixtures locales; no usa Firebase ni Azure desde el
navegador. `Journey` recorre vendedor, edición, explorador, filtros, matches y
notificaciones. Reconsulta la lista después de guardar/transicionar, comprueba
la cancelación de retirada, y prueba teclado y viewports 390×844 y 1280×900.
La reconsulta visual usa fixtures; la persistencia en Firestore se verifica por
separado con la suite backend y los datos de imagen con mocks de Azure Blob.

Desde `frontend/`, ejecutar los flujos de navegador requiere Chromium local:

```powershell
$env:SWIPEHOME_E2E_CHROME = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node --test component/flows.spec.mjs
npm test
npm run lint
npm run build
```

| CA | Prueba y método | Resultado y límite |
|---|---|---|
| CA-01 | `US10.8 recorrido vendedor-comprador persiste, filtra y comunica estados` consulta «Mis inmuebles»; `test_ca01_my_listings_query_isolation_and_actions` verifica propietario y disponibilidad en Firestore Emulator. | **Pasa con mocks/emulador.** UI con auth/API mock; identidad/aislamiento comprobados en backend, no en sesión real de navegador. |
| CA-02 | El flujo edita título, localidad y precio y vuelve a consultar la lista; `test_ca02_ca03_edit_listing_data_and_photos` guarda y relee los datos. | **Pasa con mocks/emulador.** La UI reconsulta fixture; la persistencia real de cliente se limita a Firestore Emulator. |
| CA-03 | El flujo añade/reordena fotos; `test_ca02_ca03_edit_listing_data_and_photos`, `test_edit_http_saves_interleaved_photos`, `test_invalid_multipart_photo_preserves_existing_listing` y el E2E `test_seller_edits_photos_and_coordinates_lifecycle_with_buyers`. | **Pasa con mocks/Azurite local:** el E2E confirma que el blob retirado ya no existe. Azure real no probado. |
| CA-04 | El flujo pausa y muestra explorador vacío, reactiva y aplica filtros; `test_ca04_pause_and_reactivate` cubre disponibilidad, filtros y valoraciones previas. | **Pasa con mocks/emulador.** La elegibilidad de Compradores la garantiza y verifica el backend, no un servicio real desde el navegador. |
| CA-05 | El flujo cancela y confirma retirada, ve el cierre en matches y el aviso; `test_ca05_withdraw_listing_and_notifications` comprueba historial e idempotencia de avisos. | **Pasa con mocks/emulador.** Aviso renderizado desde fixture; persistencia y ausencia de duplicados en Firestore Emulator. |
| CA-06 | `US 10.2 anuncio cerrado no se puede editar`, `US 10.2 bloqueo por propuesta o cierre` y `test_ca06_pending_selection_proposal_blocks_edition_and_availability`. | **Pasa con mocks/emulador.** Restricciones visuales mockeadas; bloqueo de negocio probado en Firestore Emulator. |
| CA-07 | `test_ca01_my_listings_query_isolation_and_actions` consulta/edita anuncios propios y ajenos; el flujo muestra el listado del vendedor. | **Pasa con mocks/emulador.** Auth del navegador mockeada; el backend verifica el 404 de otra cuenta. |
| CA-08 | Flujos de validación/error/reintento y `US10.8 tarjeta antigua no registra interés tras cierre`; `test_patch_rejects_invalid_values_for_every_editable_field` y `test_concurrent_edits_with_same_version_do_not_overwrite_silently`. | **Pasa con fixtures/emulador:** la API rechaza tarjeta antigua sin crear swipe y el 409 permanece visible tras desaparecer la tarjeta. |
| CA-09 | `test_ca09_multipart_photo_edition_and_cleanup`, pruebas de fallos inyectados y E2E con Azurite. | **Pasa con mock/emuladores locales:** blob retirado ausente y cola procesada con `attempts=0`. No se usaron servicios reales. |

La causa del borrado omitido era que el backend asumía una URL sin prefijo de
cuenta, mientras Azurite incluye `/<account>/` delante de `/<container>/`.
`_blob_name_for_url` ahora usa la ruta de `container.url`; una prueba unitaria
verifica extracción correcta y rechazo de hosts ajenos. El E2E prueba la
ausencia real del blob y el estado de la cola.

El alert 409 estaba dentro de la tarjeta retirada por el refresh. `BuyerHome`
lo presenta ahora fuera de la tarjeta; los tests de componente/E2E confirman
mensaje visible y ningún interés nuevo.

Verificación final ejecutada una vez con `python -m qa.run --suite all`:
componentes 24/24, E2E 9/9, integración 290/290, tests Node 39/39 y unitarias
Django 286 descubiertas (188 pasaron, 98 omitidas sin emuladores). Lint, build
y `git diff --check` pasan. Auth/Firestore Emulator y Azurite son locales; no
se usaron credenciales/servicios de producción ni hardware móvil físico. Azure
real no se probó, no se cambiaron dependencias y `npm audit` no se ejecutó.
Detalle por CA: [resultado.md](../resultado.md) y
[docs/TESTING.md](../docs/TESTING.md).

## US13.6 — preferencias y apertura de avisos de vivienda

Se validó en Chromium la sección de preferencias y el acceso a la vivienda desde
`PROPERTY_MATCH`: carga/reintento de preferencias, activación independiente de
filtros, permisos de Seller, datos actuales, fotografías, continuación sin
decidir, estado no disponible y retry de error temporal. Los casos existentes
son `US 13.1` y `US 13.2` en `component/flows.spec.mjs`.

Ejecución: `node --test --test-name-pattern='US 13.1|US 13.2' component/flows.spec.mjs`
**11/11**, `npm test` **48/48**, `npm run lint` correcto y `npm run build`
correcto. El build mantiene el aviso de bundle JS superior a 500 kB. Chromium
usa API/Auth fixtures, así que la persistencia se verifica por separado en
Firestore Emulator desde la suite backend; no se usó Firebase/Azure real.
Los límites por criterio están en [US13 backend](../Agents%20mds/us13_backend.md)
y [resultado.md](../resultado.md).

## S13.7 — recorrido integral de avisos compatibles

`python -m qa.run --suite e2e --story 13.7` comprueba en Chromium el recorrido
con backend real local: guardar filtros y activar alertas desde «Mi perfil»,
comprobar la misma opción en el explorador, publicar viviendas por la API,
recibir y abrir el aviso compatible, y gestionar cambios de filtros y
desactivación. Auth/Firestore usan emuladores; las fotos se almacenan en Azurite.
La interfaz explica el alcance temporal y la independencia entre filtros y
avisos. El test de componente `US 13.7 restablecer filtros conserva avisos y
explica su alcance` verifica el reset y el uso de teclado.

La ejecución validada pasó el E2E integrado y el componente, `npm test` (48/48),
lint y build. El navegador comprobó 390 px y 1280 px; no se probaron dispositivos
físicos ni servicios Azure/Firebase de producción. El build mantiene el aviso
existente por un bundle JS superior a 500 kB. Los límites CA están en
[Agents mds/us13_backend.md](../Agents%20mds/us13_backend.md) y
[resultado.md](../resultado.md).
