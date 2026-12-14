# US12.5 — Verificación de la API y privacidad del perfil

## Alcance y contrato comprobado

La respuesta propia de GET/PATCH usa `uid` como US6. El perfil relacionado
usa `id`. Ambos identifican el documento `users/{uid}`. El indicador
`seller_has_photo` del explorador no concede acceso a los bytes. Cada descarga
vuelve a comprobar la relación mediante la ruta protegida de US12.

La presentación se añade al perfil existente sin reemplazar la identidad de
Firebase Auth ni las relaciones Firestore. Todas las rutas requieren un ID token
Firebase Bearer vigente y responden con `Cache-Control: no-store`.

| Método y ruta | Función y contrato |
|---|---|
| GET `/api/profile/me` | Perfil propio más `bio` y `photo_url`; si faltan los campos heredados, `bio` es `""` y `photo_url` es `null`. |
| PATCH `/api/profile/me` | Actualiza campos permitidos de la cuenta y/o `bio`. `bio` debe ser texto de hasta 1000 caracteres; texto vacío o solo espacios se guarda como `""`. Un payload inválido devuelve 400 sin cambiar la presentación. |
| PUT `/api/profile/me/photo` | `multipart/form-data` con exactamente un archivo `photo`; JPEG, PNG o WebP validado por contenido, máximo 5 MiB (5.242.880 bytes). Devuelve 200 con `photo_url`. |
| DELETE `/api/profile/me/photo` | Elimina la foto propia y responde 204; repetir el borrado también es válido. |
| GET `/api/users/{uid}/profile` | Perfil público autorizado con solo `id`, `name`, `role`, `bio` y `photo_url`. Email y credenciales no forman parte del contrato. |
| GET `/api/users/{uid}/profile/photo` | Devuelve bytes únicamente tras la misma comprobación de autorización del perfil; añade `X-Content-Type-Options: nosniff`. |

Las lecturas de otra persona se autorizan por una vivienda activa publicada por
SELLER, una candidatura/match vigente entre BUYER y SELLER o una conversación
autorizada por un match confirmado. Las fotos no se sirven desde URL pública:
su contenedor de Azure debe ser privado y la API comprueba el acceso antes de
leer el blob. Solo el UID autenticado puede modificar su presentación; los
endpoints de escritura no reciben un UID de destino.

Errores de validación devuelven 400; perfil/foto inexistente o relación ajena,
404; token ausente/inválido, 401; y fallos internos, 500 genérico. El límite de
bio cuenta caracteres Unicode de Python (`len`), no bytes UTF-8.

Suposiciones adoptadas para concretar la verificación: la US no fija un máximo
numérico para la bio, así que se prueba el límite vigente de 1000 caracteres;
«5 MiB» se interpreta en bytes binarios (5.242.880); texto vacío o compuesto
solo por espacios se normaliza a `""`. Las relaciones permitidas se interpretan
según la autorización existente: vivienda activa, candidatura/match PENDING o
CONFIRMED y conversación con match confirmado.

## Evidencia por criterio de aceptación

Las pruebas están en `backend/accounts/test_presentation.py`, clase
`PresentationTests`. Cada caso usa cuentas sintéticas de Firebase Auth
Emulator, tokens emitidos por dicho emulador, Firestore Emulator y colecciones
con prefijos aleatorios. Los blobs se aíslan por prueba en `MemoryBlobs`, un
mock local de Azure Blob. Las solicitudes ejercitan las rutas Django con
`django.test.Client`; no son solicitudes de red a un servidor desplegado.

| CA | Prueba y comprobación | Resultado y límite |
|---|---|---|
| CA-01 — Presentación propia | `test_own_profile_legacy_validation_and_new_session`: BUYER y SELLER leen y editan `bio`, comprueban texto vacío, máximo de 1000 y persistencia tras nuevo inicio de sesión. | **Pasa con Auth/Firestore Emulator.** |
| CA-02 — Fotografía propia | `test_authentication_scope_and_live_revocation` sube y lee una foto como ambos roles; `test_photo_formats_validation_replacement_and_repeated_delete` reemplaza y elimina, y consulta el resultado. | **Pasa con emuladores y mock de Azure Blob.** |
| CA-03 — Consulta relacionada | `test_authentication_scope_and_live_revocation` comprueba lectura permitida por vivienda activa, candidatura pendiente, match confirmado y conversación; al rechazar el match se retira el acceso. | **Pasa con Auth/Firestore Emulator y mock de blobs.** |
| CA-04 — Privacidad y permisos | Los mismos casos comprueban 404 para terceros/no relacionados, 401 sin token, revocación y contrato exacto del perfil público, que excluye email y credenciales. Escritura por UID propio y rechazo de selectores se comprueban en `test_own_profile_legacy_validation_and_new_session`. | **Pasa con Auth/Firestore Emulator.** El contenedor Azure real y su política privada no se probaron. |
| CA-05 — Campos opcionales | `test_own_profile_legacy_validation_and_new_session` consulta cuentas sin `bio` ni foto y verifica `""`/`null`, sin cambiar el contrato legado `/api/auth/me`. | **Pasa con emuladores.** |
| CA-06 — Validaciones | Bio vacía, máxima, excedida y con tipos incorrectos; JPEG/PNG/WebP reales, contenido falso/truncado, MIME discordante, archivo de más de 5 MiB, campo/cantidad inválidos y archivo válido de exactamente 5 MiB. | **Pasa con emuladores y mock de blobs.** El contenido y el borde de tamaño se validan en la ruta HTTP. |
| CA-07 — Persistencia y fallos | Lectura tras nuevo login, sustitución y borrado; `test_upload_and_persistence_failures_and_ambiguous_commit` inyecta fallo después de subir y fallo Firestore, verifica perfil/blob final y reconcilia una confirmación perdida; `test_concurrent_replacements_and_deferred_cleanup` sincroniza dos sustituciones y reintenta una limpieza fallida. | **Pasa con Firestore Emulator, fallos inyectados y mock de blobs.** La limpieza diferida se verifica en el estado local; no es una prueba de disponibilidad de Azure. |

`test_us6_email_validation_and_conflict_with_bio` verifica además que un error
de identidad combinado con `bio` no cambia la presentación. Tras fortalecer
esta suite, se ejecutó el comando completo del README:
**305/305 tests pasaron**, sin omisiones, y `manage.py check` no encontró
incidencias.

## Límites

- Firebase Auth y Firestore fueron emulados localmente; no se usó Firebase real
  ni credenciales de producción.
- Azure Blob está sustituido por un mock en estos tests. No se comprobó el
  contenedor, su access policy ni la entrega mediante Azure real.
- No se modificó ni se probó la interfaz; esta US verifica la API backend.
- La excepción después de un commit confirmado representa una respuesta perdida
  simulada. La API puede responder 500 aunque el cambio esté guardado; la prueba
  verifica que la foto referenciada se conserva y no promete rollback remoto.
- No se cambiaron dependencias, esquema destructivo ni configuración de
  producción.

La verificación del recorrido de interfaz US12.6 (perfil propio, fotos,
consultas desde relaciones y límites de persistencia visual) está en
[frontend README](../frontend/README.md) y [frontend_context.md](frontend_context.md).
Esa capa usa fixtures locales y reutiliza, sin repetirlos, los 305 tests backend
de esta US.
