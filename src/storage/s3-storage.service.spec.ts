import { ConfigService } from '@nestjs/config';
import { S3StorageService } from './s3-storage.service';
import { extensionFor, libraryFileKey, profileImageKey } from './storage-keys';

function buildService(extra: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    's3.region': 'us-east-1',
    's3.bucket': 'micelio-files',
    's3.accessKeyId': 'key',
    's3.secretAccessKey': 'secret',
    's3.downloadUrlExpiresIn': 3600,
    ...extra,
  };
  return new S3StorageService({ get: (key: string) => values[key] } as unknown as ConfigService);
}

describe('S3StorageService.getSignedDownload', () => {
  afterEach(() => jest.useRealTimers());

  it('devuelve la misma URL dentro de una ventana (TTL/2) para que el cliente la cachee', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-12T10:01:00Z') });
    const service = buildService();
    const first = await service.getSignedDownload('users/u/folders/f/a.jpg');
    jest.setSystemTime(new Date('2026-12-12T10:29:00Z'));
    const second = await service.getSignedDownload('users/u/folders/f/a.jpg');

    expect(second.url).toBe(first.url);
    // Ventana 10:00–10:30, firma de 1 h: vence a las 11:00 (siempre ≥ 30 min de vida).
    expect(first.expiresAt.toISOString()).toBe('2026-12-12T11:00:00.000Z');
    expect(first.url).toContain('response-cache-control=');
  });

  it('cambia de URL al pasar a la siguiente ventana', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-12T10:29:59Z') });
    const service = buildService();
    const first = await service.getSignedDownload('k.jpg');
    jest.setSystemTime(new Date('2026-12-12T10:30:00Z'));
    const second = await service.getSignedDownload('k.jpg');

    expect(second.url).not.toBe(first.url);
  });
});

describe('S3StorageService.getSignedUploadUrl', () => {
  it('no agrega un checksum CRC32 de cuerpo vacío a la URL de subida', async () => {
    const url = await buildService().getSignedUploadUrl('k.jpg', 'image/jpeg');
    expect(url).not.toMatch(/x-amz-checksum-crc32|x-amz-sdk-checksum-algorithm/i);
  });
});

describe('S3StorageService.headObject', () => {
  it('traduce un 403 de S3 a 502 con la causa', async () => {
    const service = buildService();
    const failure = Object.assign(new Error('Forbidden'), {
      name: 'Forbidden',
      $metadata: { httpStatusCode: 403 },
    });
    (service as unknown as { client: { send: jest.Mock } }).client.send = jest
      .fn()
      .mockRejectedValue(failure);

    await expect(service.headObject('k.jpg')).rejects.toThrow(/403.*permisos IAM/);
  });
});

describe('storage-keys', () => {
  it('cuelga todo del prefijo del usuario y toma la extensión del mimeType', () => {
    expect(libraryFileKey('u1', 'f1', 'image/jpeg')).toMatch(
      /^users\/u1\/folders\/f1\/[0-9a-f-]{36}\.jpg$/,
    );
    expect(profileImageKey('u1', 'avatar', 'image/webp')).toMatch(
      /^users\/u1\/profile\/avatar\/[0-9a-f-]{36}\.webp$/,
    );
    expect(extensionFor('video/quicktime')).toBe('.mov');
    expect(extensionFor('application/x-desconocido')).toBe('');
  });
});
