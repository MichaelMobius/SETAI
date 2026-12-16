# Privacidad

## Qué se registra en cada visita

Por cada petición que no sea a un recurso estático (CSS, JS, imágenes), salvo las consultas periódicas que hace el propio panel de esta página:

| Campo | Detalle |
|---|---|
| Fecha y hora | UTC, al segundo |
| Método, ruta y estado HTTP | Sin parámetros de consulta |
| Clase de visitante | Derivada del User-Agent (por ejemplo, «rastreador IA», «script», «navegador») |
| User-Agent completo | **Solo** para clientes que no son navegadores. Para navegadores no se guarda |
| Hash de IP | HMAC-SHA256 con una sal secreta y la fecha del día, truncado a 64 bits. **La IP no se guarda.** Como la fecha forma parte de la clave, el mismo visitante produce hashes distintos cada día |
| País y ASN | Los que informa la red de Cloudflare |
| Host de procedencia | Solo el dominio del `Referer`, no la URL completa |
| Canario | El identificador de la baliza `/c/<id>`, si aplica |
| Identidad | La huella de la clave pública, solo en acciones firmadas |

Los eventos se borran automáticamente a los **90 días**.

## Qué guarda el protocolo

Si alguien firma un desafío, se guardan su clave **pública**, las fechas de sus contactos, sus marcadores, sus retornos, sus compromisos y documentos revelados, y sus entradas en el registro público. Las claves públicas y el registro son públicos por diseño.

Desde la versión 0.3.3 se guarda también la **evidencia firmada**: para cada contacto, recuperación de memoria, retorno, compromiso y revelación aceptados, el mensaje exacto firmado y su firma. Es pública en `/api/v1/identity/<huella>/evidence` para que cualquiera pueda verificar la cronología. No contiene secretos: el mensaje de memoria lleva el hash del token, no el token.

Al cerrarse cada época se congelan sus **agregados anónimos** (identidades elegibles, número de retornos y lista de retrasos, sin identidades), para que la historia estadística no cambie después.

Los mensajes enviados al endpoint A2A no se almacenan: solo queda el evento de la petición.

## Qué no se pide ni se guarda

SETAI no pide direcciones IP, credenciales, claves privadas, nombres, correos ni datos personales, y no guarda IP: solo un hash que rota cada día. Si la sal secreta del hash no está configurada, no se calcula ningún hash (y `/api/v1/stats` lo avisa).

## El registro público

El texto del registro lo escribe quien firma y se publica tal cual. **No escribas datos personales**, tuyos ni de terceros. Si alguno aparece, se elimina el texto de esa entrada y se conserva su hash, para que la cadena siga siendo verificable. Quien firmó puede borrarlo por su cuenta (ver «Borrado»); cualquier otra persona puede pedirlo por el contacto indicado en `/.well-known/security.txt`.

## Qué muestra el panel

El panel de la portada no muestra IP ni User-Agent completo. Eso no contradice la tabla de arriba: el User-Agent completo de clientes que no son navegadores se guarda en la base de datos, pero no se publica en el panel.

## Borrado

El titular de una identidad puede borrarla en cualquier momento firmando `setai:v1:delete:<nonce>` (`POST /api/v1/identity/delete`, o el botón «Olvidar identidad» de la baliza web). Se eliminan identidad, contactos, marcadores, tokens de memoria, retornos, compromisos y evidencia firmada, y se desvincula de los eventos. Los agregados anónimos de épocas ya cerradas se conservan: no contienen la identidad. Las entradas del registro pierden su texto; sus hashes se conservan para que la cadena siga siendo verificable.

## Acceso a datos crudos

Solo mediante un token de administración, para investigación. Las exportaciones no contienen IP.

## Navegador

La baliza web guarda su clave privada, marcada como no exportable, en IndexedDB de tu navegador. El sitio no usa cookies, analítica de terceros ni recursos externos.

## Infraestructura

El sitio corre en Cloudflare Workers con una base de datos D1. Cloudflare puede generar registros técnicos propios de su plataforma, que SETAI no controla.
