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

  it('firma con el endpoint público cuando está configurado', async () => {
    const service = buildService({
      's3.endpoint': 'http://localhost:9000',
      's3.publicEndpoint': 'http://192.168.1.20:9000',
      's3.forcePathStyle': true,
    });
    const { url } = await service.getSignedDownload('k.jpg');
    const upload = await service.getSignedUploadUrl('k.jpg', 'image/jpeg');

    expect(url.startsWith('http://192.168.1.20:9000/micelio-files/k.jpg')).toBe(true);
    expect(upload.startsWith('http://192.168.1.20:9000/micelio-files/k.jpg')).toBe(true);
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
