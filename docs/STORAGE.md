# Almacenamiento de archivos (S3)

Cómo se guardan, se nombran y se leen los binarios de Micelio, y qué necesita el bucket para que
todo funcione. Código: `src/storage/` (única puerta al SDK de AWS) y `src/storage/storage-keys.ts`
(único lugar donde se arman keys).

## Flujo tipo Instagram

1. **Subir** — directo al publicar (`POST /files/presign` → `PUT` → `POST /files/confirm`, sin
   carpeta) o a una carpeta si el usuario quiere (`POST /folders/:id/files/presign` → `PUT` directo del cliente al
   bucket con la URL firmada (5 min) → `POST /folders/:id/files/confirm` (el back hace
   `HeadObject`, revalida el peso real y recién ahí crea el `FileAsset`).
2. **Publicar** — `POST /posts` con los `fileAssetId` de la biblioteca. No se copia ningún
   binario: el post referencia el mismo objeto (`PostMedia → FileAsset`).
3. **Ver** — toda respuesta con medios trae `url` firmada + `expiresAt`. El **home incluye las
   publicaciones propias** (stream S), así que lo recién publicado aparece arriba de inmediato.

## Esquema de keys

Todo lo de un usuario cuelga de `users/{userId}/`:

| Key | Qué es | Quién la genera |
| --- | --- | --- |
| `users/{userId}/folders/{folderId}/{uuid}.{ext}` | Archivo de biblioteca (lo usan posts y notas) | `files` |
| `users/{userId}/uploads/{uuid}.{ext}` | Subido directo al publicar, **sin carpeta**; se borra con la publicación | `files` |
| `users/{userId}/chat/{conversationId}/{uuid}.{ext}` | Imagen enviada en un chat (del remitente; sin `FileAsset`) | `chat` |
| `users/{userId}/profile/avatar/{uuid}.{ext}` | Avatar | `users` |
| `users/{userId}/profile/banner/{uuid}.{ext}` | Portada del perfil | `users` |

- **Inmutables:** cada subida es un uuid nuevo; nunca se sobrescribe un objeto. Por eso la URL de
  un archivo puede cachearse sin miedo a ver una versión vieja.
- **Extensión desde el `mimeType` validado** (`image/jpeg` → `.jpg`), nunca desde el nombre que
  manda el cliente. El nombre original queda en `FileAsset.originalName`.
- **Un prefijo = un control:** `users/{id}/` para medir uso o borrar una cuenta;
  `users/{id}/folders/{folderId}/` para limpiar una carpeta (ya lo hace `FilesCleanupListener`);
  `users/{id}/profile/` para reglas de ciclo de vida de imágenes de perfil.
- **Legado:** avatares y portadas subidos antes del 2026-12-12 viven en `avatars/{userId}/…` y
  `banners/{userId}/…`. Siguen funcionando porque la key completa está en la base; al cambiar
  de avatar se borran. No hace falta migrarlos.
- Espacios futuros (chat, market) van bajo su propio prefijo, p. ej.
  `users/{userId}/chat/{conversationId}/…`, siempre armados en `storage-keys.ts`.

## URLs de lectura

- Firmadas (el bucket es **privado**), con TTL `AWS_S3_DOWNLOAD_URL_EXPIRES_IN` (6 h por defecto).
- **Estables por ventana:** se firman con la hora redondeada a ventanas de TTL/2, así que la misma
  key da la **misma URL** durante 3 h. El navegador y `expo-image` la sirven de caché; antes cada
  respuesta traía una URL nueva de 5 min y las imágenes se volvían a bajar (o daban `403` si la
  lista llevaba más de 5 min en pantalla).
- Llevan `response-cache-control=private, max-age=<ventana>, immutable`.
- `expiresAt` en la respuesta es el vencimiento real de la firma (siempre ≥ TTL/2 en el futuro).

## Variables de entorno

| Variable | Uso |
| --- | --- |
| `AWS_REGION` | **Debe ser la región real del bucket.** Si no coincide, las URLs firmadas fallan (`SignatureDoesNotMatch`/`PermanentRedirect`). |
| `AWS_S3_BUCKET` | Nombre del bucket. |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | Usuario IAM con la política de abajo. Con credenciales temporales (rol), la URL muere cuando vence la sesión aunque el TTL sea mayor. |
| `AWS_S3_ENDPOINT` / `AWS_S3_FORCE_PATH_STYLE` | Solo para un proveedor compatible con S3 que no sea AWS. En AWS: vacío y `false`. |
| `AWS_S3_SIGNED_URL_EXPIRES_IN` | TTL de subida (PUT), 300 s. |
| `AWS_S3_DOWNLOAD_URL_EXPIRES_IN` | TTL de lectura (GET), 21600 s; entre 600 y 604800. |

## Desarrollo local

No hay MinIO (se quitó el 2026-12-12): en local también se usa un bucket real de AWS, **aparte**
del de producción (p. ej. `micelio-dev`), con la misma CORS e IAM de abajo. Así las URLs
firmadas son de Amazon y el teléfono las alcanza igual que en producción. `docker compose up -d`
solo levanta Postgres.

## Configuración del bucket (AWS, fuera de este repo)

**Block Public Access:** todo activado (el bucket es privado; se lee solo con URL firmada).

**CORS** (Permisos → CORS). Sin esto la web no puede subir (el navegador bloquea el `PUT`) y
algunos `<video>`/canvas fallan al leer:

```json
[
  {
    "AllowedOrigins": ["http://localhost:5173", "https://TU-DOMINIO"],
    "AllowedMethods": ["GET", "HEAD", "PUT"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

La app nativa no necesita CORS (no es un navegador).

**Política IAM** del usuario del back (`s3:ListBucket` es necesario: sin él, un `HeadObject`
sobre un objeto inexistente da `403` en vez de `404` y el confirm responde `500`):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::NOMBRE-BUCKET/*" },
    { "Effect": "Allow", "Action": ["s3:ListBucket"], "Resource": "arn:aws:s3:::NOMBRE-BUCKET" }
  ]
}
```

## Diagnóstico rápido

Desde 2026-12-12 un fallo de S3 en el servidor (p. ej. el `HeadObject` del confirm) responde
`502` con la causa en `message` ("El almacenamiento respondió con error (Forbidden 403): …"), y la
app/web lo muestran tal cual. Si el `PUT` directo del cliente falla, la app muestra el código
de S3 (`SignatureDoesNotMatch`, `AccessDenied`…).

| Síntoma | Causa probable |
| --- | --- |
| Web: la subida falla con error de red / CORS en consola | Falta la política CORS o el origen de la web no está en `AllowedOrigins`. |
| `PUT` responde `403 SignatureDoesNotMatch` | El cliente no mandó `Content-Type` idéntico al `mimeType` del presign, o `AWS_REGION` no es la del bucket. |
| Imágenes `403` al rato de abrir la app | URLs vencidas: revisar `AWS_S3_DOWNLOAD_URL_EXPIRES_IN` y si las credenciales son temporales. |
| App en teléfono no sube ni ve imágenes | URLs con `localhost`: el `.env` aún apunta a MinIO. Desde 2026-12-12 no hay MinIO: usa un bucket de AWS (`micelio-dev`). |
| Imagen HEIC no se ve en la web | Chrome/Firefox no muestran HEIC; la app pide JPEG al picker. |
| `PUT` falla con `BadDigest`/`XAmzContentChecksumMismatch`, o la URL trae `x-amz-checksum-crc32=AAAAAA==` | Checksum CRC32 por defecto del SDK v3 sobre cuerpo vacío. Corregido 2026-12-12 con `requestChecksumCalculation: 'WHEN_REQUIRED'` en `S3StorageService`. |
| Lo publicado no aparece en el home | Corregido 2026-12-12: el home ahora incluye lo propio. |
