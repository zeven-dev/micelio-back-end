export const STORAGE_SERVICE = Symbol('STORAGE_SERVICE');

/** URL de lectura firmada y el instante en que deja de servir. */
export interface SignedDownload {
  url: string;
  expiresAt: Date;
}

export interface StorageService {
  /**
   * URL de lectura firmada (`AWS_S3_DOWNLOAD_URL_EXPIRES_IN`). **Estable por ventana**: la misma
   * key devuelve la misma URL durante media vida del TTL, para que el cliente (navegador,
   * `expo-image`) la sirva de su caché en vez de volver a bajarla en cada respuesta.
   */
  getSignedDownload(key: string): Promise<SignedDownload>;
  /** Atajo de `getSignedDownload` cuando no hace falta el vencimiento. */
  getSignedDownloadUrl(key: string): Promise<string>;
  getSignedUploadUrl(key: string, contentType: string, expiresInSeconds?: number): Promise<string>;
  /** `null` si el objeto no existe todavía en el bucket. */
  headObject(key: string): Promise<{ size: number } | null>;
  delete(key: string): Promise<void>;
  /**
   * Borra todos los objetos que cuelgan de un prefijo. Lo usa `files` para limpiar el bucket
   * cuando una carpeta (y su subárbol) desaparecen de la base: sus filas ya no existen, así que
   * el prefijo es el único rastro que queda de esos binarios. Devuelve cuántos borró.
   */
  deleteByPrefix(prefix: string): Promise<number>;
}
