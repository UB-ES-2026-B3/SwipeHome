> Actualización 15/11/2026: [US8 backend](us8_backend.md) documenta preferencias
> propias BUYER en Firestore, filtros persistidos y cursores ligados a configuración.
> Se conserva Firebase Bearer y US3/US4/US5. LIKE crea candidatura PENDING y aviso
> INTEREST; confirmar por el vendedor produce CONFIRMED, sin aviso BUYER nuevo en
> el código actual. Los apartados anteriores tienen valor histórico donde discrepen.
> El soporte servidor de US8.2 está implementado; sus criterios de UI quedan pendientes.

# Infraestructura vigente de SwipeHome

## Estado comprobado — 8 noviembre 2026

Django usa Firebase Auth y Firestore; las fotografías de anuncios se sirven
desde Azure Blob Storage.
`DATABASES = {}`; no se reintroducen ORM, SQLite activa, sesiones Django ni
CSRF por cookies. El usuario confirmó este stack para US 4.4–4.7.
US6 continúa según [su contrato](us6_backend.md); US4 según
[US4 backend](us4_backend.md) y el [README backend](../backend/README.md).

El registro/publicación existentes y el alojamiento Render no se sustituyen.
No se ha comprobado ni cambiado el plan de facturación o el despliegue remoto.

### Fotografías de anuncios: Azure Blob Storage

Las fotografías se guardan en **Azure Blob Storage** (Azure for Students,
sugerido por el profesor; sin tarjeta). Firebase se usa para Auth y Firestore;
la configuración de fotos ya no forma parte del cliente Firebase.

- Cuenta de almacenamiento creada por Arnau; contenedor `listings` con nivel
  de acceso anónimo **«Blob»**: cada foto se lee por su URL sin credenciales,
  pero el contenedor no se puede listar. No subir nada privado a ese contenedor.
- Blobs `{uid}/{uuid}` con su `Content-Type`, sin prefijo: el contenedor ya
  separa las fotos de anuncios (el prefijo `listings/` solo tenía sentido con
  el bucket único de Firebase). Firestore guarda la URL pública
  `https://<cuenta>.blob.core.windows.net/listings/{uid}/{uuid}`. No hay token
  de descarga ni SAS.
- `accounts/repository.py` sigue siendo el único módulo que sube y borra fotos
  (misma compensación: se borran si Firestore falla con certeza, se conservan
  si la escritura pudo confirmarse). `accounts/azure_storage.py` crea el
  cliente de forma perezosa, como `firebase.py`.
- Variables: `AZURE_STORAGE_CONNECTION_STRING` (obligatoria para publicar;
  **secreto**, contiene la clave de la cuenta; solo en Render o en la sesión
  local) y `AZURE_STORAGE_CONTAINER` (por defecto `listings`). Se exige la
  cadena con `AccountKey`; una con `SharedAccessSignature` se rechaza porque el
  token acabaría en las URLs públicas. La cadena nunca aparece en logs ni
  mensajes de error: solo se registran nombres de clase de las excepciones.
- En local se carga con `$env:AZURE_STORAGE_CONNECTION_STRING =
  (Get-Clipboard -Raw).Trim()` y se comprueba `.Length` y `.Substring(0, 30)`;
  `Read-Host -AsSecureString` puede no recibir el pegado y dejarla vacía.
- **Límites de red** (`azure_storage.py`): 2 reintentos lineales de ~1 s
  (±1 s), conexión 5 s y lectura 5 s. Son tiempos sin progreso por operación,
  no límites a la duración total de una subida de 5 MB. Una operación fallida
  tarda como máximo ~19 s (medido: 17,5 s contra un host que descarta paquetes;
  2 s con DNS inexistente), por debajo de los 30 s de timeout de gunicorn, así
  que la limpieza llega a ejecutarse. Con los valores por defecto del SDK eran
  84 s. **No se sube `--timeout` de gunicorn:** Render gratuito tiene un único
  worker síncrono y una subida lenta bloquearía a todos. Las subidas usan
  `overwrite=True` para que un reintento tras una respuesta perdida no dé 409.
  Límite conocido: si Azure cae entre dos fotos, borrar las ya subidas también
  falla; quedan huérfanas y el log lo indica.
- Los tests no usan Azure: el cliente se simula. El SDK es `azure-storage-blob`
  (puro Python) con `azure-core` e `isodate`, fijados en `requirements.txt`.

La evolución US4 añade `swipes/matches` y amplía la colección existente
`notifications`. No hay migraciones SQL ni conversión/borrado de datos.
LIKE genera directamente match y aviso en una transacción Firestore.
La unicidad es la del path canónico; las referencias/valores los impone el
servicio Admin, que no debe saltarse. Se mantienen cerrados los accesos directos
de clientes a Firestore.

Se conservan los índices de avisos y se incorpora el índice de exploración:
`backend/firestore.indexes.json`. `backend/firebase.json` configura despliegue
solo de índices. El comando y la revisión de compatibilidad de datos remotos
están en el README. Los índices no se han publicado en esta tarea.

Pruebas únicamente con emuladores demo en loopback: Auth 9099, Firestore 8080,
Node 24 y Java 21. La última suite completa de US6.8 pasa 171 tests sin
omisiones; CI prepara ambos emuladores y Java 21. El emulador no certifica
índices de producción. No se emplearon credenciales de producción, ni se
modificaron cuentas, anuncios o fotos remotos.

US6.9 verificó el cliente de perfil/logout contra Auth Emulator, con API
interceptada, en viewports de escritorio y móvil emulado. No se usó Firebase de
producción ni un dispositivo físico; detalles en el README frontend.

## CI (GitHub Actions) — 30 noviembre 2026

`.github/workflows/ci.yml` se ejecuta en cada PR hacia `dev`, `main` o
`release` y en cada push a `dev`. Ningún job usa secretos ni credenciales de
producción: las suites de QA solo hablan con el proyecto demo
`demo-swipehome-us4` y con la clave pública de Azurite.

| Job | Qué ejecuta |
|---|---|
| Backend (Django) | `manage.py check` y `manage.py test accounts properties qa.test_environment` sin emuladores (las etiquetas de `BASE` en `backend/qa/run.py`). |
| Frontend (React) | `npm test` (`tests/*.test.mjs`), lint y build. |
| Integración (emuladores + Azurite) | `python -m qa.run --suite integration`: `BASE` más `properties.workflow_integration` con Auth, Firestore y Azurite. |
| Componentes (Vite + Chromium) | `python -m qa.run --suite components`: `frontend/component/flows.spec.mjs` en Chrome headless. |
| E2E (navegador) | `python -m qa.run --suite e2e`: `properties.workflow_e2e`, `properties.selection_e2e`, `accounts.auth_e2e` y `properties.management_e2e`. Cada caso de componentes dispone su propio BrowserContext; Azurite local valida limpieza de fotos retiradas. |
| Docker (backend) | Construye la imagen, comprueba `/api/health` y el límite de 600 MB. |

`backend/qa/run.py` es la única fuente de las etiquetas de cada suite y
arranca y cierra los emuladores y Azurite; el YAML no las repite. Los tres
jobs de QA no se cancelan entre sí si uno falla, tienen un límite de 25
minutos y, si fallan, suben la carpeta `.qa/` (capturas, DOM y logs) como
artefacto `qa-<suite>`.

## Azure (en migración) — 23 noviembre 2026

Se prepara el repositorio para alojar SwipeHome en Azure (Azure for Students).
**Render sigue siendo producción y la vía de vuelta atrás** hasta que el smoke
test en Azure pase; los cambios no alteran su comportamiento. En el repositorio
solo hay código y configuración: los recursos de Azure no se han creado.

### Arquitectura acordada

- **Backend:** imagen Docker (`backend/Dockerfile`) construida en la nube con
  `az acr build` (contexto `backend/`) y ejecutada en **Azure Container Apps**,
  ingress con puerto destino 8000. El ingress termina el TLS y reenvía
  `X-Forwarded-Proto`. gunicorn: 2 workers × 4 hilos, `--timeout 30` (no se
  sube: los límites de Azure Blob de arriba están calculados para ese valor).
  Imagen `python:3.12-slim`, usuario sin privilegios, sin secretos dentro.
- **Frontend:** **Azure Static Web Apps** (plan Free). No puede proxificar
  `/api` a un backend externo, así que el frontend llama a la URL absoluta del
  backend y Django responde con cabeceras CORS para el origen de SWA.
  `frontend/public/staticwebapp.config.json` reescribe las rutas de React
  Router a `/index.html` (excepto `/assets/*` y ficheros estáticos).
- **Sin cambios:** Firebase Auth, Firestore y Azure Blob Storage.

### Variables nuevas

| Variable | Dónde | Valor |
|---|---|---|
| `DJANGO_BEHIND_TLS_PROXY` | Container Apps | `1`: Django confía en `X-Forwarded-Proto` (`SECURE_PROXY_SSL_HEADER`). En Render no hace falta: ya lo activa `RENDER_EXTERNAL_HOSTNAME`. Nunca sin un proxy delante, o el cliente podría falsificar la cabecera. |
| `CORS_ALLOWED_ORIGINS` | Container Apps | Orígenes del frontend separados por comas, p. ej. `https://<app>.azurestaticapps.net`. Vacía = ningún origen (local y Render, donde todo es mismo origen). Sin credenciales CORS: la API usa `Authorization: Bearer`, no cookies. |
| `VITE_API_BASE_URL` | Build del frontend en SWA | URL del backend sin `/api`, p. ej. `https://<app>.<región>.azurecontainerapps.io`. Se fija al compilar. Vacía = rutas relativas `/api/...`, que necesitan el proxy de Vite en local y el rewrite de Render. |

Además, Container Apps necesita las mismas variables que Render (ver el
[README backend](../backend/README.md), apartado Docker) y `ALLOWED_HOSTS` con
su dominio, porque fuera de Render no existe `RENDER_EXTERNAL_HOSTNAME`.

### Por qué `.dockerignore` es una lista blanca

`az acr build` sube el contexto desde el equipo de quien lo lanza, y
`backend/` puede contener en local el JSON de la cuenta de servicio de
Firebase, ficheros `.env`, `.venv` o `db.sqlite3`. Una lista negra deja pasar
cualquier fichero con un nombre no previsto. Por eso se excluye todo (`*`) y
solo se vuelven a incluir `requirements.txt`, `manage.py`, `config/`,
`accounts/` y `properties/`; dentro de ellos se excluyen otra vez tests,
`__pycache__`, `*.json` y `.env*`. Si se añade un paquete Python nuevo, hay que
incluirlo en `.dockerignore` o no llegará a la imagen.

### Verificación

El job «Docker (backend)» del CI construye la imagen, la arranca, espera a que
`/api/health` responda `{"status": "ok"}` y falla si la imagen descomprimida
supera 600 MB. Render sigue como producción hasta que el smoke test en Azure
pase; hasta entonces no se retira ni se cambia su configuración.

## Despliegue continuo — 13 diciembre 2026

`.github/workflows/deploy.yml` publica en Azure el código de `main`:

- **Backend:** Container App `swipehome-api` (grupo `swipehome-rg`), imagen
  pública `ghcr.io/arnaupasccual/swipehome-backend:main-<sha de 7 caracteres>`.
  URL: `https://swipehome-api.wittymoss-9b4c9ba8.germanywestcentral.azurecontainerapps.io`.
- **Frontend:** sitio web estático de la cuenta de almacenamiento
  `swipehomeweb`, contenedor `$web`, en
  `https://swipehomeweb.z1.web.core.windows.net`.

El workflow solo cambia la imagen y los ficheros estáticos. Las variables y
secretos de la Container App (Django, Firebase, Azure Blob, CORS...) se
gestionan en Azure y el workflow no los toca.

### Cuándo se ejecuta

- En cada push a `main` (también al mezclar un PR) y a mano con
  `workflow_dispatch`.
- Solo desde `main`: la identidad de Azure solo acepta tokens de `main`, así
  que desde otra rama el primer paso falla antes de subir nada.
- Grupo de concurrencia `deploy-production` sin cancelación: se despliega una
  sola vez a la vez, los siguientes esperan en cola y nunca se corta un
  despliegue a medias.

### Qué hace cada job

**Backend**

1. Comprueba que los secretos no estén vacíos (sin imprimir valores).
2. Construye `backend/` para `linux/amd64`, con la etiqueta
   `org.opencontainers.image.source` del repositorio, y sube
   `main-<sha>` a GHCR.
3. Inicia sesión en Azure por OIDC y ejecuta
   `az containerapp update --image ...` (solo la imagen).
4. Espera hasta ~4 min a que la revisión nueva sea la última revisión lista,
   con la imagen nueva, y a que `GET /api/health` devuelva
   `{"status": "ok"}`. La app escala a cero, así que el primer arranque es
   lento. Si no lo consigue, falla y lista las revisiones (nombre, salud y
   estado de aprovisionamiento).

**Frontend** (solo si Backend termina bien)

1. Comprueba los secretos y las variables.
2. Node 20, `npm ci` y `npm run build` con las cinco `VITE_*`.
3. Comprueba que existe `dist/staticwebapp.config.json` y que el host del
   backend aparece en `dist/assets/*.js`: si `VITE_API_BASE_URL` está mal, se
   para antes de publicar.
4. Sube `dist/` a `$web` con `--auth-mode login` (Entra ID, sin claves de la
   cuenta), en este orden:
   - `assets/*` con `Cache-Control: public, max-age=31536000, immutable`;
   - el resto con `max-age=300`;
   - `index.html` al final con `no-cache`, para que nunca apunte a un asset
     que aún no existe.

   Los assets de versiones anteriores no se borran: las pestañas abiertas con
   el `index.html` anterior los siguen pidiendo.
5. Comprueba que el `.js` de entrada tiene un Content-Type de JavaScript y que
   la raíz del sitio responde 200 y referencia ese fichero.

### Identidad y permisos

Se usa la identidad administrada asignada por el usuario `swipehome-deployer`,
con una credencial federada para GitHub Actions en la rama `main`. Funciona
por OIDC, sin contraseñas ni secretos de cliente. Roles:

| Rol | Ámbito |
|---|---|
| Contributor | Container App `swipehome-api` |
| Storage Blob Data Contributor | Cuenta de almacenamiento `swipehomeweb` |
| Reader | Grupo de recursos `swipehome-rg` |

### Secretos y variables del repositorio

Settings → Secrets and variables → Actions. Si falta alguno, el primer paso
del job falla y dice cuál (nunca muestra valores).

- **Secrets:** `GHCR_TOKEN`, `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`,
  `AZURE_SUBSCRIPTION_ID`.
- **Variables:** `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`,
  `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`, `VITE_API_BASE_URL`.
  Son variables y no secretos porque acaban en el JavaScript público.

### Redesplegar a mano

Actions → Deploy → Run workflow → rama `main`. Despliega el último commit de
`main`: reconstruye su imagen (sobrescribe la etiqueta `main-<sha>`) y vuelve
a subir el frontend.

### Volver atrás

- **Backend:** portal de Azure → Container App `swipehome-api` → Revisions:
  activar la revisión anterior. Por CLI, lo mismo se consigue con
  `az containerapp update -n swipehome-api -g swipehome-rg --image ghcr.io/arnaupasccual/swipehome-backend:main-<sha anterior>`.
- **Frontend:** volver a ejecutar el workflow sobre el commit anterior:
  Actions → Deploy → abrir la ejecución de ese commit → Re-run all jobs.
  «Run workflow» siempre toma el último commit de `main`, así que no sirve
  para esto. La re-ejecución despliega también el backend de ese commit.
- Las dos vías son temporales: el siguiente push a `main` vuelve a desplegar
  `main`. Para que dure, hay que revertir el commit en `main`.

El plan de migración y las situaciones de ramas/despliegue de octubre que
siguen son historial; no son instrucciones para cambiar ahora la arquitectura.

<details>
<summary>Historial anterior a US4 (conservado como referencia)</summary>

# Contexto de infraestructura (base de datos, despliegue y autenticación)

> Estado US6 (22 octubre 2026): se conserva Firebase Auth + Firestore.
> El contrato vigente de edición del perfil, contraseña y logout está en
> [us6_backend.md](us6_backend.md). Nombre/email actuales se leen de Auth;
> rol y relaciones permanecen en Firestore. Los apartados anteriores a esta
> adaptación que describen sesiones Django son históricos.

Responsable: Arnau (DevOps). Última actualización: 18 de octubre de 2026.

**Este documento es la referencia vigente para base de datos, despliegue y
autenticación.** Donde contradiga a `backend_context.md` o a
`project_context.md` en estos tres temas, manda este documento. El resto
(reglas de negocio, user stories, validaciones) sigue en los otros ficheros.

> **Si eres un agente de IA trabajando en este repositorio: lee la sección
> "Reglas para agentes" antes de tocar `backend/accounts/`.**

---

## 1. Decisiones de stack (acordadas por el equipo, 16 octubre 2026)

| Capa | Decisión |
|---|---|
| Frontend | React (Vite) |
| Backend | Python + Django |
| Base de datos | **Firestore** (NoSQL, Google Cloud) |
| Autenticación | **Firebase Auth** (en migración, ver sección 4) |
| Hosting backend | **Render**, plan gratuito |
| Hosting frontend | Firebase Hosting o Vercel (pendiente) |
| Docker | **No se usa.** Solo si el profesor lo exige. |
| Fotos de anuncios | Azure Blob Storage; los tests de US3-7 usan mocks y no prueban una subida real. Ver la sección de fotografías de anuncios anterior. |

Restricción dura del proyecto: **coste cero, sin tarjeta de crédito.**
Cualquier propuesta que requiera un servicio de pago queda descartada.

## 2. Proyecto de Firebase (ya creado)

- **Project ID:** `swipehome-a51d7`
- **Plan:** Spark (gratuito)
- **Firestore:** edición Standard, modo producción (reglas cerradas),
  región `europe-southwest1` (Madrid). La región es permanente.
- **Authentication:** proveedor Email/Password activado.
- **Cuenta de servicio:** la clave privada JSON la custodia Arnau y se
  configura **solo** como variable de entorno en Render
  (`FIREBASE_SERVICE_ACCOUNT_JSON`). **Nunca se sube al repositorio ni se
  comparte por chat.** Si alguien la necesita, que la pida a Arnau.
- El `firebaseConfig` del frontend (apiKey, authDomain, projectId...) **no es
  secreto**: está pensado para viajar en el bundle de JavaScript. Es distinto
  de la clave de la cuenta de servicio, que sí lo es.

Cuotas gratuitas relevantes (por proyecto y día): 50.000 lecturas,
20.000 escrituras, 20.000 borrados, 1 GiB almacenado.

## 3. Despliegue en Render

- Servicio web gratuito, construido desde GitHub. Sin Docker.
- Root directory `backend`, runtime Python 3.
- Build: `pip install -r requirements.txt`
- Start: `gunicorn config.wsgi:application --bind 0.0.0.0:$PORT`

**Dos consecuencias importantes del plan gratuito:**

1. **El sistema de ficheros es efímero.** Se borra en cada redespliegue,
   reinicio **y cada vez que el servicio se duerme**, cosa que ocurre tras
   15 minutos sin tráfico. Por eso **SQLite no sirve en producción**: los
   usuarios registrados desaparecerían varias veces al día. No es un problema
   de configuración, es así por diseño en el plan gratuito.
2. **El servicio tarda ~1 minuto en despertar** tras estar dormido. Conviene
   abrir la app unos minutos antes de una demo o una revisión del profesor.

Variables de entorno en Render: `DJANGO_SECRET_KEY`, y más adelante
`FIREBASE_SERVICE_ACCOUNT_JSON` y `FIREBASE_PROJECT_ID`.
`RENDER_EXTERNAL_HOSTNAME` la inyecta Render automáticamente.

## 4. Autenticación: estado real y plan

### Situación actual (lo que hay en `dev`)

El registro y el login usan el **ORM de Django + sesiones + SQLite**:
modelo `accounts.User`, migraciones, `django.contrib.sessions`, cookies
`HttpOnly/Secure/SameSite=Lax` y CSRF. El frontend
(`frontend/src/api/auth.js`) ya consume ese contrato con
`credentials: 'include'` y cabecera `X-CSRFToken`.

Además, `backend/accounts/views.py` importa **`sqlite3` directamente** para
detectar emails duplicados (compara el texto del error
`UNIQUE constraint failed: accounts_user.email`). Eso ata el código a SQLite
en concreto, no solo al ORM.

### Por qué hay que cambiarlo

Por la sección 3.1: en Render, SQLite se borra varias veces al día. La base
de datos acordada por el equipo es Firestore, y **el ORM de Django no habla
con Firestore**. Por tanto el mecanismo de sesiones de Django (que guarda las
sesiones en una tabla de la base de datos) tampoco se sostiene.

### Plan acordado

Migrar registro y login a **Firebase Auth**:

- El **frontend** se autentica con el SDK de Firebase y obtiene un ID token.
- El frontend envía ese token en la cabecera `Authorization: Bearer <token>`.
- **Django** solo verifica el token con `firebase-admin` y lee/escribe el
  documento de perfil en la colección `users` de Firestore.
- Desaparecen: el modelo `User`, las migraciones, `django.contrib.sessions`,
  el CSRF de estos endpoints y el import de `sqlite3`.

**Lo que SÍ se conserva, sin tocar una línea:** `backend/accounts/validation.py`.
Está comprobado que no toca modelos ni base de datos: solo valida formato.
`validate_registration` y `validate_login` siguen siendo válidos tal cual, con
las mismas reglas (nombre 2–80, email normalizado y ≤254, contraseña 15–128 en
registro y 1–128 en login, rol `SELLER` o `BUYER`).

Lo que hay que rehacer: las vistas de `accounts/views.py`, sus tests, y la
parte de `frontend/src/api/auth.js` que gestiona cookies y CSRF.

### Nota honesta sobre el orden de las cosas

El contrato de sesiones/CSRF que hay ahora en `backend_context.md` **era**
correcto cuando se escribió. Esta migración lo sustituye de forma explícita,
no silenciosa. Si estás leyendo `backend_context.md` sección 5
("no cambiar el mecanismo silenciosamente"), este documento es ese cambio
anunciado.

## 5. Modelado en Firestore (orientación)

- Se piensa en **colecciones de documentos**, no en tablas:
  `users`, `listings`, `swipes`, `matches`.
- Se desnormaliza lo que la interfaz lee junto.
- Unicidad mediante IDs compuestos, p. ej. el id del swipe
  `{seekerId}_{listingId}`.
- **Punto débil conocido:** filtrar por varios campos a la vez (los filtros de
  perfil, las recomendaciones) exige un índice compuesto por cada combinación.
  A la escala de este proyecto, la solución acordada es traer un conjunto de
  candidatos con uno o dos filtros indexados y **terminar de filtrar en Python**.
- Cuidado con la cuota de 50.000 lecturas/día: un feed de swipes que relea
  todos los anuncios en cada swipe la agota rápido. Paginar.

## 6. Reglas para agentes (y para quien programe a mano)

1. **No añadas modelos nuevos al ORM de Django** ni migraciones. La base de
   datos destino es Firestore; todo modelo nuevo es trabajo que habrá que
   deshacer.
2. **No asumas SQLite** ni ninguna base de datos relacional. En concreto, no
   detectes errores comparando textos de excepciones de `sqlite3`.
3. **No construyas funcionalidad nueva encima de las sesiones de Django.**
   Si necesitas saber quién es el usuario, asume que vendrá de un token
   verificado, no de `request.user` con cookie de sesión.
4. **No toques `backend/accounts/validation.py`.** Se conserva tal cual.
5. **Todo acceso a Firestore irá en un único módulo** (`accounts/repository.py`
   o similar). Las vistas no llaman a Firestore directamente. Así, si algún día
   hay que cambiar de base de datos, se reescribe un fichero y no veinte.
6. **Nunca subas credenciales.** Ni claves de cuenta de servicio, ni ficheros
   `.env` con valores reales. Para añadir una variable nueva, documéntala en
   `backend/.env.example` con el valor vacío.
7. **Si tu tarea choca con este documento, pregunta a Arnau antes de
   implementar.** Es más barato que rehacerlo.

## 7. Estado de las ramas (18 octubre 2026)

- `dev` — rama de trabajo, al día.
- `main` — **vacía de código** (solo README y `Agents mds`). El revert de la
  PR #45 se mezcló aquí y eliminó todo el código, backend y frontend
  incluidos; el "reapply" (PR #48) solo llegó a `dev`. Nada se ha perdido:
  está todo en el historial.

  **Decisión: se deja así de momento**, hasta que el backend y el frontend
  estén cuadrados con Firebase. `main` solo recibirá trabajo terminado.

  > ⚠️ **AVISO IMPORTANTE para quien haga el merge a `main` en el futuro.**
  > Una PR normal de `dev` a `main` **no restaura el código**. Está
  > comprobado: git la da por buena ("Automatic merge went well"), sin
  > conflictos ni avisos, y `main` se queda con 6 ficheros, sin backend ni
  > frontend.
  >
  > El motivo: respecto al ancestro común (el merge de la PR #45, que sí
  > tenía todo el código), `main` borró los ficheros y `dev` acabó igual que
  > el ancestro tras revertir y reaplicar. Git interpreta que solo una rama
  > hizo un cambio —el borrado— y lo respeta.
  >
  > Para mergear de verdad hay que hacer **una** de estas dos cosas:
  > 1. Revertir el revert en `main` (`git revert` del commit `fdf29ff`) y
  >    mergear `dev` después, o
  > 2. Dejar `main` apuntando directamente al mismo commit que `dev`.
  >
  > Si alguien abre la PR sin esto, parecerá correcta y dejará `main` vacía.
- `deploy/render-bootstrap` — configuración de despliegue (gunicorn, endpoint
  `GET /api/health`, hosts de Render). No toca `accounts/`.

## 8. Pendiente

- Arreglar `main`.
- Primer despliegue verde en Render.
- Implementar la migración a Firebase Auth (sección 4).
- CI con GitHub Actions: ejecutar los tests en cada PR y proteger `main`.
- Hosting del frontend y configuración de CORS.

</details>
