# Pruebas de QA de SwipeHome

Desde la raíz, con Python 3.13, Node 24, Java 21, Chrome o Edge y Azurite:

```powershell
py -3.13 -m venv backend/.venv
.\backend\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
npm.cmd --prefix frontend ci
npm.cmd install --global azurite@3.38.0
.\scripts\test.cmd --suite unit
.\scripts\test.cmd --suite components
.\scripts\test.cmd --suite integration
.\scripts\test.cmd --suite e2e
```

El ejecutor usa el proyecto demo `demo-swipehome-us4`, Auth y Firestore
en los puertos locales 9099 y 8080, y Azurite en el 10000. Inicia los
servicios que falten y cierra las instancias que inició. Las capturas y los
logs quedan en `.qa/`. Se puede fijar el ejecutable de Chromium mediante
`SWIPEHOME_E2E_CHROME` y seleccionar casos mediante `--test`. En integración
y E2E el selector es una ruta Django con puntos. En componentes se interpreta
como expresión regular del título.

## Regresión de limpieza de fotografías y aviso 409 (US10.8)

La reproducción inicial de
`properties.management_e2e.ManagementBrowserTests.test_seller_edits_photos_and_coordinates_lifecycle_with_buyers`
falló contra Azurite: la URL del blob era
`http://127.0.0.1:10000/devstoreaccount1/listings/<uid>/<blob>`, pero
`accounts.repository._blob_name_for_url` esperaba `/<container>/` desde la raíz
del path. Devolvía `None`; `_delete_photo_blob` retornaba sin borrar y los
llamantes marcaban la cola `processed=true`, `attempts=0`. Es un defecto backend
al interpretar URLs con prefijo de cuenta Azurite, no una prueba defectuosa.
La corrección deriva el prefijo del path de `container.url` y sigue validando
esquema, host y prefijo para no aceptar URLs externas. La misma extracción
sirve con URLs del endpoint Azure de producción (`/<container>/...`), aunque
no se hicieron conexiones ni pruebas con credenciales de producción.

La reproducción UI de tarjeta antigua mostró que el 409 se generaba y la
tarjeta desaparecía correctamente, pero el alert se renderizaba dentro de esa
tarjeta. `BuyerHome` ahora coloca el alert fuera de la tarjeta y conserva el
mensaje después de refrescar. La regresión automatizada confirma el 409 visible
y que no se registra interés.

El E2E añade aserciones de que el blob retirado ya no aparece en Azurite y de
que el registro de limpieza es único y queda coherente (`processed=true`,
`attempts=0` tras la eliminación síncrona). También hay un test unitario del
path Azurite que conserva la comprobación de rechazo de hosts externos.

El harness de componentes libera cada `BrowserContext` al terminar el test;
el recorrido E2E de gestión reutiliza el contexto del Vendedor para desktop,
evitando acumulación de pestañas y límites de recursos en Chromium.

## Verificación final del árbol corregido

Se ejecutó una vez `python -m qa.run --suite all`, que ejecuta las cuatro suites:

| Suite | Resultado |
|---|---|
| Unit | Django encontró 286 tests; 188 pasaron y 98 se omitieron por no usar emuladores en ese nivel. `npm test`: 39/39. |
| Components | 24/24. |
| Integration | 290/290 con Auth/Firestore Emulator y Azurite. |
| E2E | 9/9 con Chromium y servicios locales. Incluye la regresión de limpieza de foto y el recorrido de gestión. |

`npm run lint`, `npm run build` y `git diff --check` también pasan. Antes de
la corrección, el E2E de gestión fallaba porque la foto retirada permanecía en
Azurite pese a `photo_cleanup.processed=true`, `attempts=0`; después pasa y
verifica la ausencia del blob y la cola. Antes del fix UI, la prueba de
componente fallaba porque el alert 409 desaparecía con la tarjeta; después
comprueba que el mensaje sigue visible y que no se genera interés.

Archivos de producción corregidos: `backend/accounts/repository.py` y
`frontend/src/pages/BuyerHome.jsx`. Regresiones añadidas en
`backend/properties/test_management.py`, `backend/properties/management_e2e.py`
y `frontend/component/flows.spec.mjs`; estabilidad de Chromium ajustada en
`frontend/e2e/chromium.mjs` y `frontend/e2e/management.mjs`.

No se usan servicios ni credenciales de producción; Auth/Firestore Emulator y
Azurite son locales. La compatibilidad con URLs de Azure se deduce de su path
normal de contenedor y del host configurado, pero Azure real no se probó. Los
viewports móvil y escritorio se emulan en Chromium de escritorio, no son
pruebas en dispositivos físicos. No se modificaron dependencias.
