# Módulo `storage`

**Responsabilidad:** abstracción de almacenamiento de objetos. Interfaz `StorageService`
(`getSignedDownloadUrl`, `getSignedUploadUrl`, `headObject`, `delete`, `deleteByPrefix`) con
implementación S3
(`s3-storage.service.ts`). **Desde la Fase 0.5 no existe subida server-side**: los binarios
suben directo del cliente a S3 con la URL de `getSignedUploadUrl` (`PutObjectCommand` firmado);
el backend solo entrega esa URL y confirma con `headObject` que el objeto ya llegó antes de
persistir cualquier metadato. Por eso ya no hay método `upload(buffer)` en la interfaz.

`deleteByPrefix(prefix)` (2026-09-02) borra todo lo que cuelga de un prefijo, listando y
borrando por páginas de 1000 (`ListObjectsV2` + `DeleteObjects`), y devuelve cuántos objetos
borró. La usa `files` al limpiar una carpeta borrada: sus filas ya no existen, así que el
prefijo es el único rastro de esos binarios. **Este módulo no sabe qué significa un prefijo** —
quién lo arma es el dominio dueño de esas keys.

## Reglas del módulo
- Ningún otro módulo habla con el SDK de AWS directamente: siempre a través de
  `StorageService`.
- MinIO en local / S3 real en producción se controla solo por variables de entorno
  (`AWS_S3_ENDPOINT`, `AWS_S3_FORCE_PATH_STYLE`); no introducir ramas de código por entorno.
- Las URLs de lectura siempre son firmadas y con expiración; el bucket permanece privado.
- **Esquema de keys centralizado** (2026-12-12) en `storage-keys.ts`: todo bajo
  `users/{userId}/` (`folders/{folderId}/…` biblioteca, `profile/avatar/…`, `profile/banner/…`),
  extensión desde el `mimeType`. Los módulos dueños (`files`, `users`) llaman a esas funciones;
  nadie arma keys a mano. Espacios nuevos (chat, market) = función nueva ahí, no buckets nuevos.
  Esquema, legado (`avatars/`, `banners/`) y configuración del bucket: `docs/STORAGE.md`.
- Lectura: `getSignedDownload(key)` → `{ url, expiresAt }`, TTL
  `AWS_S3_DOWNLOAD_URL_EXPIRES_IN` firmado por ventanas de TTL/2 (URL estable y cacheable).
  `AWS_S3_PUBLIC_ENDPOINT` firma las URLs para los clientes con otro host (MinIO + teléfono).
- El bucket necesita su propia política CORS (fuera de este repo) que permita `PUT` con header
  `Content-Type` desde los orígenes de la web y la app; sin eso, la subida directa del cliente
  falla en el navegador aunque el backend esté bien.
