import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  NotFound,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { BadGatewayException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SignedDownload, StorageService } from './storage.service';

@Injectable()
export class S3StorageService implements StorageService {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly defaultExpiresIn: number;
  private readonly downloadExpiresIn: number;

  constructor(private readonly configService: ConfigService) {
    const endpoint = this.configService.get<string>('s3.endpoint');

    this.client = this.createClient(endpoint);
    this.bucket = this.configService.get<string>('s3.bucket')!;
    this.defaultExpiresIn = this.configService.get<number>('s3.signedUrlExpiresIn') ?? 300;
    this.downloadExpiresIn = this.configService.get<number>('s3.downloadUrlExpiresIn') ?? 21600;
  }

  private createClient(endpoint: string | undefined): S3Client {
    return new S3Client({
      region: this.configService.get<string>('s3.region'),
      endpoint: endpoint || undefined,
      forcePathStyle: this.configService.get<boolean>('s3.forcePathStyle') ?? false,
      // El SDK v3 (≥ 3.729) agrega por defecto un checksum CRC32 a cada PUT. En una URL
      // **prefirmada** ese checksum se calcula sobre un cuerpo vacío (`x-amz-checksum-crc32=
      // AAAAAA==`) y S3 rechaza el binario real que sube el cliente. Solo cuando la operación lo
      // exige, no siempre.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: {
        accessKeyId: this.configService.get<string>('s3.accessKeyId')!,
        secretAccessKey: this.configService.get<string>('s3.secretAccessKey')!,
      },
    });
  }

  /**
   * Firma con un `signingDate` redondeado hacia abajo a ventanas de TTL/2: dentro de una misma
   * ventana la URL es **idéntica** (mismo `X-Amz-Date`, misma firma), así que el navegador y
   * `expo-image` la sirven de caché como haría Instagram con su CDN, y aun así siempre le
   * queda al menos TTL/2 de vida. Las keys son inmutables (uuid nuevo por archivo), por eso el
   * `Cache-Control` puede ser `immutable` hasta el vencimiento de la firma.
   */
  async getSignedDownload(key: string): Promise<SignedDownload> {
    const ttlMs = this.downloadExpiresIn * 1000;
    const windowMs = ttlMs / 2;
    const signingDate = new Date(Math.floor(Date.now() / windowMs) * windowMs);
    const expiresAt = new Date(signingDate.getTime() + ttlMs);

    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      // Va en la URL (y en la firma), así que es igual para toda la ventana. `max-age` = una
      // ventana: lo que se cachee en cualquier momento de ella sigue firmado al menos ese tiempo.
      ResponseCacheControl: `private, max-age=${Math.floor(windowMs / 1000)}, immutable`,
    });
    const url = await getSignedUrl(this.client, command, {
      expiresIn: this.downloadExpiresIn,
      signingDate,
    });
    return { url, expiresAt };
  }

  async getSignedDownloadUrl(key: string): Promise<string> {
    return (await this.getSignedDownload(key)).url;
  }

  async getSignedUploadUrl(
    key: string,
    contentType: string,
    expiresInSeconds?: number,
  ): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: contentType,
    });
    return getSignedUrl(this.client, command, {
      expiresIn: expiresInSeconds ?? this.defaultExpiresIn,
    });
  }

  async headObject(key: string): Promise<{ size: number } | null> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return { size: result.ContentLength ?? 0 };
    } catch (error) {
      if (error instanceof NotFound) {
        return null;
      }
      throw toStorageError(error);
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  /**
   * Lista y borra por páginas (S3 lista de a 1000 y borra de a 1000 por llamada), así que un
   * subárbol grande no se carga entero en memoria ni pide un objeto a la vez.
   */
  async deleteByPrefix(prefix: string): Promise<number> {
    let continuationToken: string | undefined;
    let deleted = 0;

    do {
      const listed = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        }),
      );
      const keys = (listed.Contents ?? [])
        .map((object) => object.Key)
        .filter((key): key is string => key !== undefined);

      if (keys.length > 0) {
        await this.client.send(
          new DeleteObjectsCommand({
            Bucket: this.bucket,
            Delete: { Objects: keys.map((Key) => ({ Key })) },
          }),
        );
        deleted += keys.length;
      }
      continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined;
    } while (continuationToken !== undefined);

    return deleted;
  }
}

/**
 * Un fallo de S3 llega al cliente como `502` con la causa legible, no como un `500` genérico:
 * casi siempre es configuración del bucket (credenciales, región, permisos), y así se ve en la
 * app sin tener que leer los logs del servidor. Ver `docs/STORAGE.md`, "Diagnóstico rápido".
 */
function toStorageError(error: unknown): BadGatewayException {
  const name = error instanceof Error ? error.name : 'Desconocido';
  const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
  const hint =
    status === 403
      ? 'revisa las credenciales y los permisos IAM (s3:GetObject, s3:ListBucket)'
      : status === 301 || name === 'PermanentRedirect'
        ? 'AWS_REGION no coincide con la región del bucket'
        : name === 'NoSuchBucket'
          ? 'el bucket de AWS_S3_BUCKET no existe'
          : 'revisa la configuración S3 del servidor';
  return new BadGatewayException(
    `El almacenamiento respondió con error (${name}${status ? ` ${status}` : ''}): ${hint}`,
  );
}
