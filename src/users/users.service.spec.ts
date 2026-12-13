import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PostsService } from '../posts/posts.service';
import { PrismaService } from '../prisma/prisma.service';
import { SocialService } from '../social/social.service';
import { StorageService } from '../storage/storage.service';
import { UserAccountsService } from './user-accounts.service';
import { UsersService } from './users.service';

describe('UsersService', () => {
  let usersService: UsersService;
  let prisma: {
    user: {
      findUnique: jest.Mock;
      findMany: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
    };
    $queryRaw: jest.Mock;
  };
  let storage: jest.Mocked<StorageService>;
  let configService: ConfigService;
  let social: {
    getMutualIds: jest.Mock;
    getGraphInfoFor: jest.Mock;
    canViewWithGraph: jest.Mock;
    canView: jest.Mock;
  };
  let posts: { countByAuthorIds: jest.Mock };
  let accounts: { verifiedUserIds: jest.Mock };

  /** Grafo vacío: nadie sigue a nadie, que es el estado por defecto de estas pruebas. */
  const emptyGraph = {
    followersCount: 0,
    followingCount: 0,
    viewerFollows: false,
    followsViewer: false,
  };

  const baseUser = {
    id: 'user-1',
    email: 'ada@example.com',
    passwordHash: 'hash',
    name: 'Ada Lovelace',
    username: 'ada',
    cedula: '1020304050',
    role: 'USER',
    bio: null,
    avatarKey: null,
    bannerKey: null,
    isPublic: false,
    accountType: null,
    requestedAccountType: null,
    feedLayout: 'GRID',
    feedColumns: 3,
    feedGap: 2,
  };

  beforeEach(() => {
    prisma = {
      user: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    storage = {
      getSignedDownloadUrl: jest.fn().mockResolvedValue('https://signed.example/avatar.png'),
      getSignedDownload: jest.fn().mockResolvedValue({
        url: 'https://signed.example/avatar.png',
        expiresAt: new Date('2099-01-01'),
      }),
      getSignedUploadUrl: jest.fn().mockResolvedValue('https://signed.example/upload'),
      headObject: jest.fn().mockResolvedValue({ size: 1024 }),
      delete: jest.fn().mockResolvedValue(undefined),
      deleteByPrefix: jest.fn().mockResolvedValue(0),
    };
    // Mock por clave, no un valor único: avatar y portada tienen topes distintos
    // (`uploads.maxAvatarMb` vs. `uploads.maxBannerMb`) y confundirlos es justo el error que
    // estas pruebas vigilan.
    configService = {
      get: jest.fn((key: string) =>
        key === 'uploads.maxAvatarMb' ? 5 : key === 'uploads.maxBannerMb' ? 10 : 300,
      ),
    } as unknown as ConfigService;
    social = {
      getMutualIds: jest.fn().mockResolvedValue([]),
      getGraphInfoFor: jest.fn(async (ids: string[]) => new Map(ids.map((id) => [id, emptyGraph]))),
      // La regla real vive en `social`; aquí se replica su semántica para no acoplar las
      // pruebas de `users` a su implementación.
      canViewWithGraph: jest.fn(
        (
          owner: { id: string; isPublic: boolean },
          viewerId: string | undefined,
          graph: { viewerFollows: boolean; followsViewer: boolean },
        ) =>
          // `viewerId !== undefined` es parte de la regla real: un visitante sin sesión nunca
          // debe volverse "el dueño" por comparar dos `undefined`.
          (viewerId !== undefined && viewerId === owner.id) ||
          owner.isPublic ||
          (graph.viewerFollows && graph.followsViewer),
      ),
      canView: jest.fn(async (owner: { id: string; isPublic: boolean }, viewerId?: string) =>
        viewerId !== undefined && viewerId === owner.id ? true : owner.isPublic,
      ),
    };
    posts = { countByAuthorIds: jest.fn(async () => new Map<string, number>()) };
    accounts = { verifiedUserIds: jest.fn(async () => new Set<string>()) };
    usersService = new UsersService(
      prisma as unknown as PrismaService,
      configService,
      storage,
      social as unknown as SocialService,
      posts as unknown as PostsService,
      accounts as unknown as UserAccountsService,
    );
  });

  describe('getPublicProfile', () => {
    it('throws NotFoundException when the username does not exist', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(usersService.getPublicProfile('missing', 'viewer-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('omits bio for a private profile viewed by a stranger', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, isPublic: false });

      const result = await usersService.getPublicProfile('ada', 'other-user');

      expect(result.bio).toBeUndefined();
      expect(result.followersCount).toBe(0);
    });

    it('includes bio for a public profile', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, isPublic: true, bio: 'Hola' });

      const result = await usersService.getPublicProfile('ada', 'other-user');

      expect(result.bio).toBe('Hola');
    });

    it('includes bio when the viewer is the owner, even if private', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, isPublic: false, bio: 'Hola' });

      const result = await usersService.getPublicProfile('ada', 'user-1');

      expect(result.bio).toBe('Hola');
    });

    // La ruta es `@OptionalAuth()`: se comparte por link, así que puede no haber viewer.
    describe('viewed by an anonymous visitor (no session)', () => {
      it('includes bio for a public profile', async () => {
        prisma.user.findUnique.mockResolvedValue({ ...baseUser, isPublic: true, bio: 'Hola' });

        const result = await usersService.getPublicProfile('ada');

        expect(result.bio).toBe('Hola');
      });

      it('omits bio for a private profile', async () => {
        prisma.user.findUnique.mockResolvedValue({ ...baseUser, isPublic: false, bio: 'Hola' });

        const result = await usersService.getPublicProfile('ada');

        expect(result.bio).toBeUndefined();
        expect(result.username).toBe('ada');
      });

      // Sin viewer, `user.id === viewerId` no debe volverse cierto por comparar undefined
      // contra un id ausente: un perfil privado sin dueño nunca se abre.
      it('never treats the anonymous visitor as the owner', async () => {
        prisma.user.findUnique.mockResolvedValue({
          ...baseUser,
          id: undefined,
          isPublic: false,
          bio: 'Hola',
        });

        const result = await usersService.getPublicProfile('ada');

        expect(result.bio).toBeUndefined();
      });
    });
  });

  describe('getMe', () => {
    it('includes email and role, never the cedula', async () => {
      prisma.user.findUnique.mockResolvedValue(baseUser);

      const result = await usersService.getMe('user-1');

      expect(result.email).toBe('ada@example.com');
      expect(result.role).toBe('USER');
      expect(result).not.toHaveProperty('cedula');
    });
  });

  // Fase 2: el dueño cura cómo se ve su feed y quien tenga acceso lo ve igual.
  describe('feedSettings', () => {
    it('viaja con el perfil de quien tiene acceso', async () => {
      prisma.user.findUnique.mockResolvedValue({
        ...baseUser,
        isPublic: true,
        feedLayout: 'MASONRY',
        feedColumns: 4,
        feedGap: 1,
      });

      const result = await usersService.getPublicProfile('ada', 'other-user');

      expect(result.feedSettings).toEqual({ layout: 'MASONRY', columns: 4, gap: 1 });
    });

    it('se omite en la vista limitada de un perfil privado', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, isPublic: false });

      const result = await usersService.getPublicProfile('ada', 'other-user');

      expect(result.feedSettings).toBeUndefined();
    });

    it('updateMe escribe solo las claves presentes', async () => {
      prisma.user.findUnique.mockResolvedValue(baseUser);
      prisma.user.update.mockResolvedValue(baseUser);

      await usersService.updateMe('user-1', { feedSettings: { columns: 5 } });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: {
          name: undefined,
          bio: undefined,
          isPublic: undefined,
          feedLayout: undefined,
          feedColumns: 5,
          feedGap: undefined,
        },
      });
    });
  });

  describe('changeUsername', () => {
    const DAY = 24 * 60 * 60 * 1000;

    it('el primer cambio siempre se permite y marca la fecha', async () => {
      prisma.user.findUnique
        .mockResolvedValueOnce({ ...baseUser, usernameChangedAt: null }) // requireById
        .mockResolvedValueOnce(null); // username libre
      prisma.user.update.mockImplementation(async ({ data }) => ({ ...baseUser, ...data }));

      const me = await usersService.changeUsername('user-1', 'ada.nueva');

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: {
          username: 'ada.nueva',
          usernameChangedAt: expect.any(Date),
          searchText: 'ada.nueva ada lovelace',
        },
      });
      expect(me.username).toBe('ada.nueva');
      expect(me.usernameChangeAvailableAt).not.toBeNull();
    });

    it('rechaza dentro de los 15 días con USERNAME_CHANGE_COOLDOWN', async () => {
      prisma.user.findUnique.mockResolvedValueOnce({
        ...baseUser,
        usernameChangedAt: new Date(Date.now() - 3 * DAY),
      });

      const error = await usersService.changeUsername('user-1', 'otro').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({
        code: 'USERNAME_CHANGE_COOLDOWN',
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('permite de nuevo pasados los 15 días', async () => {
      prisma.user.findUnique
        .mockResolvedValueOnce({ ...baseUser, usernameChangedAt: new Date(Date.now() - 16 * DAY) })
        .mockResolvedValueOnce(null);
      prisma.user.update.mockImplementation(async ({ data }) => ({ ...baseUser, ...data }));

      await expect(usersService.changeUsername('user-1', 'otro')).resolves.toMatchObject({
        username: 'otro',
      });
    });

    it('409 USERNAME_TAKEN si otro lo usa', async () => {
      prisma.user.findUnique
        .mockResolvedValueOnce({ ...baseUser, usernameChangedAt: null })
        .mockResolvedValueOnce({ ...baseUser, id: 'user-2', username: 'tomado' });

      await expect(usersService.changeUsername('user-1', 'tomado')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('el mismo username no cuenta como cambio', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, usernameChangedAt: null });

      await usersService.changeUsername('user-1', 'ada');
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });

  // Regla de visibilidad de la Fase 2 (el follow mutuo llega con `social`, Fase 3).
  describe('canViewContentOf', () => {
    it('el dueño siempre puede', async () => {
      await expect(usersService.canViewContentOf('user-1', 'user-1')).resolves.toBe(true);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('un tercero solo si el perfil es público (la decide `social`)', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'user-1', isPublic: true });
      await expect(usersService.canViewContentOf('user-1', 'otro')).resolves.toBe(true);

      prisma.user.findUnique.mockResolvedValue({ id: 'user-1', isPublic: false });
      await expect(usersService.canViewContentOf('user-1', 'otro')).resolves.toBe(false);
      expect(social.canView).toHaveBeenCalled();
    });

    it('un usuario inexistente no muestra contenido', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(usersService.canViewContentOf('fantasma')).resolves.toBe(false);
    });
  });

  // Fase 3: los cuatro campos sociales de `UserPublic` los aporta el grafo, y el follow mutuo
  // abre la vista extendida de un perfil privado.
  describe('grafo social en UserPublic', () => {
    it('devuelve los conteos y la relación que reporta `social`', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, isPublic: true });
      social.getGraphInfoFor.mockResolvedValue(
        new Map([
          [
            'user-1',
            { followersCount: 3, followingCount: 7, viewerFollows: true, followsViewer: false },
          ],
        ]),
      );

      const result = await usersService.getPublicProfile('ada', 'otro');

      expect(result).toEqual(
        expect.objectContaining({
          followersCount: 3,
          followingCount: 7,
          viewerFollows: true,
          followsViewer: false,
        }),
      );
    });

    it('abre la vista extendida de un perfil privado con follow mutuo', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, isPublic: false, bio: 'Hola' });
      social.getGraphInfoFor.mockResolvedValue(
        new Map([
          [
            'user-1',
            { followersCount: 1, followingCount: 1, viewerFollows: true, followsViewer: true },
          ],
        ]),
      );

      const result = await usersService.getPublicProfile('ada', 'otro');

      expect(result.bio).toBe('Hola');
      expect(result.feedSettings).toBeDefined();
    });
  });

  describe('presignAvatar', () => {
    it('throws UnsupportedMediaTypeException for a disallowed mime type', async () => {
      await expect(
        usersService.presignAvatar('user-1', { mimeType: 'application/pdf', size: 100 }),
      ).rejects.toBeInstanceOf(UnsupportedMediaTypeException);
    });

    it('throws PayloadTooLargeException when the declared size exceeds the limit', async () => {
      await expect(
        usersService.presignAvatar('user-1', {
          mimeType: 'image/png',
          size: 10 * 1024 * 1024,
        }),
      ).rejects.toBeInstanceOf(PayloadTooLargeException);
    });

    it('returns a signed upload URL scoped to the user', async () => {
      const result = await usersService.presignAvatar('user-1', {
        mimeType: 'image/png',
        size: 1024,
      });

      expect(result.key.startsWith('users/user-1/profile/avatar/')).toBe(true);
      expect(result.uploadUrl).toBe('https://signed.example/upload');
    });
  });

  describe('updateAvatar', () => {
    it('throws ForbiddenException when the key does not belong to the user', async () => {
      await expect(
        usersService.updateAvatar('user-1', { key: 'users/other-user/profile/avatar/x.png' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('throws NotFoundException when the object never reached S3', async () => {
      storage.headObject.mockResolvedValueOnce(null);
      await expect(
        usersService.updateAvatar('user-1', { key: 'users/user-1/profile/avatar/new.png' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('confirms the avatar and deletes the previous one', async () => {
      prisma.user.findUnique.mockResolvedValue({
        ...baseUser,
        avatarKey: 'avatars/user-1/old.png',
      });
      prisma.user.update.mockResolvedValue({
        ...baseUser,
        avatarKey: 'users/user-1/profile/avatar/new.png',
      });

      await usersService.updateAvatar('user-1', { key: 'users/user-1/profile/avatar/new.png' });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { avatarKey: 'users/user-1/profile/avatar/new.png' },
      });
      expect(storage.delete).toHaveBeenCalledWith('avatars/user-1/old.png');
    });

    // La URL prefirmada no impone tamaño: el `size` del presign era una promesa del cliente.
    // Solo el tamaño real de S3 decide, y el binario pasado de peso no puede quedar en el bucket.
    it('rejects and deletes an object that exceeds the limit on S3', async () => {
      storage.headObject.mockResolvedValueOnce({ size: 10 * 1024 * 1024 });

      await expect(
        usersService.updateAvatar('user-1', { key: 'users/user-1/profile/avatar/big.png' }),
      ).rejects.toBeInstanceOf(PayloadTooLargeException);

      expect(storage.delete).toHaveBeenCalledWith('users/user-1/profile/avatar/big.png');
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });

  // Fase 4.5. La portada comparte camino con el avatar (presign → PUT → confirm) pero tiene su
  // propio prefijo, su propia columna y su propio tope: estas pruebas vigilan justamente que el
  // camino compartido no confunda los tres.
  describe('portada de perfil', () => {
    it('firma la subida bajo el prefijo del banner, no el del avatar', async () => {
      const result = await usersService.presignBanner('user-1', {
        mimeType: 'image/jpeg',
        size: 1024,
      });

      expect(result.key).toMatch(/^users\/user-1\/profile\/banner\//);
    });

    it('acepta un tamaño que el avatar rechazaría, porque su tope es propio', async () => {
      const sevenMb = 7 * 1024 * 1024;

      await expect(
        usersService.presignAvatar('user-1', { mimeType: 'image/jpeg', size: sevenMb }),
      ).rejects.toBeInstanceOf(PayloadTooLargeException);
      await expect(
        usersService.presignBanner('user-1', { mimeType: 'image/jpeg', size: sevenMb }),
      ).resolves.toBeDefined();
    });

    it('rechaza un mimeType que no sea JPEG, PNG o WEBP', async () => {
      await expect(
        usersService.presignBanner('user-1', { mimeType: 'image/gif', size: 1024 }),
      ).rejects.toBeInstanceOf(UnsupportedMediaTypeException);
    });

    it('rechaza una key de otro usuario', async () => {
      await expect(
        usersService.updateBanner('user-1', { key: 'users/other-user/profile/banner/x.png' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('confirma la portada en su propia columna y borra la anterior', async () => {
      prisma.user.findUnique.mockResolvedValue({
        ...baseUser,
        bannerKey: 'banners/user-1/old.png',
      });
      prisma.user.update.mockResolvedValue({
        ...baseUser,
        bannerKey: 'users/user-1/profile/banner/new.png',
      });

      await usersService.updateBanner('user-1', { key: 'users/user-1/profile/banner/new.png' });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { bannerKey: 'users/user-1/profile/banner/new.png' },
      });
      expect(storage.delete).toHaveBeenCalledWith('banners/user-1/old.png');
    });

    it('quitar la portada la borra de S3 y deja la columna en null', async () => {
      prisma.user.findUnique.mockResolvedValue({
        ...baseUser,
        bannerKey: 'banners/user-1/old.png',
      });
      prisma.user.update.mockResolvedValue({ ...baseUser, bannerKey: null });

      const result = await usersService.removeBanner('user-1');

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { bannerKey: null },
      });
      expect(storage.delete).toHaveBeenCalledWith('banners/user-1/old.png');
      expect(result.bannerUrl).toBeNull();
    });

    it('quitar una portada que no existe no escribe ni borra nada', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, bannerKey: null });

      await usersService.removeBanner('user-1');

      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(storage.delete).not.toHaveBeenCalled();
    });
  });

  // Fase 4.5 (postsCount) y Fase 4.6 (notesCount). El conteo es un dato de `posts`: `users` lo
  // pide por servicio y nunca cuenta la tabla por su cuenta (regla 7), una vez por `kind`. Un
  // autor sin filas de ese `kind` no sale del `groupBy`, así que la ausencia tiene que
  // resolverse como 0 y no como `undefined`.
  describe('postsCount', () => {
    it('toma el conteo de PostsService, uno por kind', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, isPublic: true });
      posts.countByAuthorIds.mockImplementation(async (_ids: string[], kind: string) =>
        kind === 'MEDIA' ? new Map([['user-1', 7]]) : new Map([['user-1', 2]]),
      );

      const result = await usersService.getPublicProfile('ada', 'viewer-1');

      expect(posts.countByAuthorIds).toHaveBeenCalledWith(['user-1'], 'MEDIA');
      expect(posts.countByAuthorIds).toHaveBeenCalledWith(['user-1'], 'NOTE', 'viewer-1');
      expect(result.postsCount).toBe(7);
      expect(result.notesCount).toBe(2);
    });

    it('es 0 cuando el autor no tiene publicaciones', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, isPublic: true });
      posts.countByAuthorIds.mockResolvedValue(new Map());

      const result = await usersService.getPublicProfile('ada', 'viewer-1');

      expect(result.postsCount).toBe(0);
    });

    it('se devuelve también en la vista limitada de un perfil privado', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...baseUser, isPublic: false });
      posts.countByAuthorIds.mockResolvedValue(new Map([['user-1', 3]]));

      const result = await usersService.getPublicProfile('ada', 'stranger');

      expect(result.bio).toBeUndefined();
      expect(result.postsCount).toBe(3);
    });
  });

  describe('búsqueda (Fase 9)', () => {
    it('searchUserIds normaliza q, ignora texto vacío y devuelve los ids en orden', async () => {
      prisma.$queryRaw.mockResolvedValue([{ id: 'b' }, { id: 'a' }]);

      await expect(usersService.searchUserIds('   ', 10, 0)).resolves.toEqual([]);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();

      await expect(usersService.searchUserIds(' ÁDA_% ', 10, 20)).resolves.toEqual(['b', 'a']);
      const values = prisma.$queryRaw.mock.calls[0].slice(1) as unknown[];
      // q normalizada (sin acento ni mayúsculas) y con los comodines escapados.
      expect(values).toContain('%ada\\_\\%%');
      expect(values).toContain('ada_%');
      expect(values.slice(-2)).toEqual([10, 20]);
    });

    it('searchUserMatches devuelve id y nivel textual, con offset 0 y el límite pedido', async () => {
      prisma.$queryRaw.mockResolvedValue([
        { id: 'b', tier: 0 },
        { id: 'a', tier: BigInt(2) },
      ]);

      await expect(usersService.searchUserMatches('   ', 200)).resolves.toEqual([]);
      await expect(usersService.searchUserMatches('ada', 200)).resolves.toEqual([
        { id: 'b', tier: 0 },
        { id: 'a', tier: 2 },
      ]);
      const values = prisma.$queryRaw.mock.calls[0].slice(1) as unknown[];
      expect(values.slice(-2)).toEqual([200, 0]);
    });

    it('findVisibleAuthorIds une públicos activos, mutuos activos y al propio viewer', async () => {
      // 1.ª consulta: públicos; 2.ª: los mutuos que siguen en pie (el baneado se cae).
      prisma.user.findMany
        .mockResolvedValueOnce([{ id: 'pub' }])
        .mockResolvedValueOnce([{ id: 'mutuo-activo' }]);
      social.getMutualIds.mockResolvedValue(['mutuo-activo', 'mutuo-baneado']);

      const ids = await usersService.findVisibleAuthorIds('viewer');

      expect(new Set(ids)).toEqual(new Set(['viewer', 'pub', 'mutuo-activo']));
      const publicWhere = prisma.user.findMany.mock.calls[0][0].where;
      expect(publicWhere.isPublic).toBe(true);
      expect(publicWhere.emailVerifiedAt).toEqual({ not: null });
      expect(publicWhere.OR).toEqual([
        { status: 'ACTIVE' },
        { status: 'SUSPENDED', suspendedUntil: { lte: expect.any(Date) } },
      ]);
    });

    it('mantiene searchText al cambiar el nombre y el username', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...baseUser });
      prisma.user.update.mockResolvedValue({ ...baseUser });

      await usersService.updateMe('user-1', { name: 'Ádá Ñ' });
      expect(prisma.user.update.mock.calls[0][0].data.searchText).toBe('ada ada n');
    });
  });
});
