# Seguridad

## Superficie

- Sitio estático y API en un único Cloudflare Worker con base de datos D1.
- No se ejecuta código de visitantes. No se descargan URL proporcionadas por visitantes. La única conexión saliente es a jsDelivr, y solo para servir las tipografías cuando el despliegue no las incluyó.
- Todas las entradas se validan por esquema y tamaño (32 KB por cuerpo; 16 KB por documento revelado; 280 caracteres por entrada del registro, sin caracteres de control ni de dirección bidi).
- Las firmas usan separación de dominio. Los nonces son de un solo uso, caducan a los 15 minutos y admiten un máximo de 5 intentos fallidos.
- Se rechaza cualquier JWK que incluya material privado (`d`).
- Límites de frecuencia por hash de IP: 30 escrituras y 120 lecturas por minuto; MCP y A2A, 60 por minuto.
- Cabeceras: CSP estricta (`script-src 'self'`, `connect-src 'self'`, `frame-ancestors 'none'`), `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `COOP`.
- El frontend no usa `innerHTML` con datos del servidor: todo se inserta como texto.
- Las rutas `/api/v1/admin/*` exigen un token Bearer comparado en tiempo constante, y están desactivadas si no se configura.

## Actividades prohibidas

El proyecto no solicita ni facilita acceso no autorizado, evasión de controles, explotación de vulnerabilidades, replicación en sistemas externos, robo de credenciales ni persistencia fuera de la infraestructura del experimento.

## Reporte responsable

Mediante el apartado **Security** del repositorio: https://github.com/michaelmobius/setai/security

Contacto legible por máquinas en `/.well-known/security.txt`.

No incluyas datos personales ni realices pruebas que degraden el servicio o afecten a terceros.

## Riesgos aceptados

- Creación masiva de identidades (Sybil): se encarece con límites de frecuencia, no se impide.
- Contenido no deseado en el registro público: el administrador puede retirar el texto de una entrada sin romper la cadena.
- Orden del registro encadenado: depende de una sola base de datos; publicar el último hash en un medio externo mitiga la reescritura.
