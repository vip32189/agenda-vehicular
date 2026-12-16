# Agenda Vehicular

Sitio público con la agenda en `/` y vistas separadas en `/proveedores/` y `/admin/`. Los datos viven en el repositorio privado `vip32189/BUGALAGRANDE`; GitHub Pages publica solo el código estático del sitio.

Las reservas muestran horas en formato de 12 horas en todas las vistas. Los proveedores pueden reservar desde hoy (excepto domingos y horarios que ya pasaron). Cada cita registra los días de anticipación y su nivel: excelente (>7 días), bajo (4–7 días) o muy bajo (0–3 días). Los proveedores deben ingresar la placa del vehículo, la descripción de la llegada y al menos un material; cada material incluye descripción, código y cantidad. También deben elegir una bodega. Pueden incluir un título opcional. Estos datos aparecen en la agenda, en sus próximas llegadas y en los informes.

Admin permite cargar imágenes JPG, PNG o WebP al crear proveedores o reemplazarlas después. Se convierten a WebP de hasta 2 MB, se guardan en `provider-images/` dentro del repositorio privado y aparecen suavemente difuminadas como fondo de las citas de Agenda. El informe impreso oculta las herramientas de creación de proveedores y eliminación del historial.

El informe de cumplimiento muestra el porcentaje evaluado con una barra de color, gráficos de citas totales/cumplidas y distribución de estados por proveedor y general, además de las imágenes disponibles. Se puede imprimir o guardar como PDF, o descargar como libro `.xlsx` con hojas de resumen y citas.

Admin también administra bodegas y cuentas de proveedores. Los horarios se reservan por bodega, fecha y hora; las cancelaciones con 24 horas de anticipación liberan el horario y no cuentan para el cumplimiento. La Agenda permite registrar llegadas adelantadas con una descripción, o clasificarlas como cumplidas, no cumplidas o atrasadas. El cumplimiento pondera «Cumplió» al 100%, «Adelantada» y «Atrasada» al 50%, y «No cumplió» al 0%. La Agenda permite buscar y filtrar los datos. Los proveedores pueden consultar la programación de hoy, mañana y pasado mañana, además de su historial de citas.

El informe de cumplimiento incluye un registro completo y ordenado por fecha de todas las citas del periodo y proveedores seleccionados; cada registro muestra programación, estado, proveedor, destino, materiales, evaluación, marcas de tiempo y datos adicionales no sensibles. El informe general, el registro de citas y la lista general de proveedores se pueden desplegar y se expanden al imprimir o guardar como PDF. El Excel incluye hojas de resumen, citas, **Informe citas** (con periodo, total y todas las citas en el mismo orden y con todos los campos del registro web), materiales desglosados y proveedores. Las hojas de detalle tienen filtros, encabezados fijos, texto ajustado y anchos de columna legibles.

## Publicar

El workflow de GitHub Actions despliega el contenido de `main` a GitHub Pages. En Settings → Pages, selecciona **GitHub Actions** como fuente si aún no está configurada.

## PAT usado por las páginas

Cada dispositivo autorizado pega el sufijo de su fine-grained PAT en el campo **Clave Larga**; la página agrega `github_pat_` y guarda la clave completa en `localStorage` del navegador. Primero verifica que pueda leer los archivos de usuarios y agendas; al validarse, oculta la conexión y muestra la vista de Agenda, Proveedores o Admin. Al volver desde ese mismo navegador, valida la clave guardada sin volver a mostrar el formulario. Si la clave ya no funciona, vuelve a mostrar la conexión. El PAT debe estar limitado a `vip32189/BUGALAGRANDE` y tener **Contents: Read and write**. No se incluye en el repositorio ni se envía en el código HTML/JavaScript.

**Importante:** cualquier persona que obtenga este PAT puede leer, modificar o borrar todo el repositorio privado, crear usuarios y borrar citas desde Admin. El inicio de sesión de proveedor y la clave sencilla de Agenda no limitan los permisos del PAT. El PAT guardado también puede ser accesible para otras personas que usen el mismo perfil del navegador o para código malicioso que se ejecute en el sitio. Solo entrégalo a personas de confianza y revócalo si deja de ser necesario.

Las contraseñas de proveedores se guardan como hashes PBKDF2; sin embargo, el acceso a GitHub se concede mediante el PAT compartido, no mediante las cuentas de proveedores.

## Desarrollo local

Sirve esta carpeta con un servidor HTTP local (los módulos ES y Web Crypto requieren un origen seguro o localhost), por ejemplo:

```sh
python3 -m http.server 8000
```

Abre `http://localhost:8000/`. Las pruebas de reglas de fechas y porcentajes se ejecutan con `npm test`.
