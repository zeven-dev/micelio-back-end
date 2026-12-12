import { randomUUID } from 'crypto';

/**
 * **Único lugar** donde se define el esquema de keys del bucket (ver `docs/STORAGE.md`).
 * Todo binario de un usuario cuelga de `users/{userId}/`, así que un prefijo basta para medir
 * cuánto ocupa, auditarlo o borrarlo entero al cerrar la cuenta:
 *
 * ```
 * users/{userId}/folders/{folderId}/{uuid}.{ext}   biblioteca (posts y notas la referencian)
 * users/{userId}/uploads/{uuid}.{ext}              subido al publicar, sin carpeta
 * users/{userId}/profile/avatar/{uuid}.{ext}       avatar
 * users/{userId}/profile/banner/{uuid}.{ext}       portada del perfil
 * users/{userId}/chat/{conversationId}/{uuid}.{ext}  imagen enviada en un chat (del remitente)
 * ```
 *
 * Las keys son **inmutables**: un archivo nuevo es siempre un uuid nuevo (nunca se sobrescribe),
 * por eso los clientes pueden cachearlas sin miedo. La extensión sale del `mimeType` validado,
 * nunca del nombre que manda el cliente. Keys antiguas (`avatars/…`, `banners/…`) siguen
 * funcionando: la key se guarda completa en la base y aquí solo se generan las nuevas.
 */

export type ProfileImageKind = 'avatar' | 'banner';

const EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-matroska': 'mkv',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/webm': 'weba',
  'audio/flac': 'flac',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
};

export function userPrefix(userId: string): string {
  return `users/${userId}/`;
}

export function libraryFolderPrefix(userId: string, folderId: string): string {
  return `${userPrefix(userId)}folders/${folderId}/`;
}

export function libraryFileKey(userId: string, folderId: string, mimeType: string): string {
  return `${libraryFolderPrefix(userId, folderId)}${randomUUID()}${extensionFor(mimeType)}`;
}

/** Archivos subidos directo al publicar, sin carpeta (la carpeta es opcional). */
export function looseUploadsPrefix(userId: string): string {
  return `${userPrefix(userId)}uploads/`;
}

export function looseFileKey(userId: string, mimeType: string): string {
  return `${looseUploadsPrefix(userId)}${randomUUID()}${extensionFor(mimeType)}`;
}

export function profileImagePrefix(userId: string, kind: ProfileImageKind): string {
  return `${userPrefix(userId)}profile/${kind}/`;
}

export function profileImageKey(userId: string, kind: ProfileImageKind, mimeType: string): string {
  return `${profileImagePrefix(userId, kind)}${randomUUID()}${extensionFor(mimeType)}`;
}

/** Imágenes de un chat: cuelgan del **remitente**, no de la conversación (un prefijo = un usuario). */
export function chatImagePrefix(userId: string, conversationId: string): string {
  return `${userPrefix(userId)}chat/${conversationId}/`;
}

export function chatImageKey(userId: string, conversationId: string, mimeType: string): string {
  return `${chatImagePrefix(userId, conversationId)}${randomUUID()}${extensionFor(mimeType)}`;
}

/** `.jpg`, `.mp4`… o vacío si el tipo no está mapeado (el tipo real va en `Content-Type`). */
export function extensionFor(mimeType: string): string {
  const extension = EXTENSION_BY_MIME[mimeType.toLowerCase()];
  return extension ? `.${extension}` : '';
}
