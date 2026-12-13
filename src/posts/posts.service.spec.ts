import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { FileType } from '@prisma/client';
import { DOMAIN_EVENTS } from '../events/domain-events';
import { FilesService } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import { SocialService } from '../social/social.service';
import { StorageService } from '../storage/storage.service';
import { UserPublicView, UsersService } from '../users/users.service';
import { PostAccessService } from './post-access.service';
import { PostInteractionsService } from './post-interactions.service';
import { RankingService } from '../ranking/ranking.service';
import { PostsService } from './posts.service';

const AUTHOR_ID = 'author-1';
const VIEWER_ID = 'viewer-1';
/** Lo que devuelve `PostAccessService.visibleWhere`: lo no borrado y visible para el viewer. */
const VISIBLE = { deletedAt: null, OR: [{ visibility: 'PUBLIC' }] };

const authorView: UserPublicView = {
  id: AUTHOR_ID,
  username: 'ada',
  name: 'Ada',
  avatarUrl: null,
  bannerUrl: null,
  isPublic: true,
  accountType: null,
  isVerified: false,
  postsCount: 0,
  notesCount: 0,
  followersCount: 0,
  followingCount: 0,
  viewerFollows: false,
  followsViewer: false,
};

function postRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'post-1',
    authorId: AUTHOR_ID,
    kind: 'MEDIA',
    description: null,
    tags: [],
    position: 0,
    title: null,
    coverFileAssetId: null,
    visibility: 'PUBLIC',
    deletedAt: null,
    createdAt: new Date('2026-09-01T10:00:00.000Z'),
    updatedAt: new Date('2026-09-01T10:00:00.000Z'),
    media: [
      { id: 'media-1', postId: 'post-1', fileAssetId: 'file-1', order: 0, width: 800, height: 600 },
    ],
    blocks: [],
    ...overrides,
  };
}

function noteRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'note-1',
    authorId: AUTHOR_ID,
    kind: 'NOTE',
    description: null,
    tags: [],
    position: 0,
    title: 'Sobre el proceso',
    coverFileAssetId: null,
    visibility: 'PUBLIC',
    deletedAt: null,
    createdAt: new Date('2026-09-01T10:00:00.000Z'),
    updatedAt: new Date('2026-09-01T10:00:00.000Z'),
    media: [],
    blocks: [
      {
        id: 'block-1',
        postId: 'note-1',
        position: 0,
        type: 'PARAGRAPH',
        text: 'Hola mundo',
        fileAssetId: null,
        caption: null,
      },
    ],
    ...overrides,
  };
}

describe('PostsService', () => {
  let service: PostsService;
  let prisma: {
    post: {
      findMany: jest.Mock;
      findUnique: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
      delete: jest.Mock;
      groupBy: jest.Mock;
    };
    postMedia: { deleteMany: jest.Mock };
    postBlock: { deleteMany: jest.Mock };
    postAudience: { deleteMany: jest.Mock; findMany: jest.Mock };
    savedPost: { findMany: jest.Mock };
    $transaction: jest.Mock;
    $queryRaw: jest.Mock;
  };
  let ranking: { getAuthorAffinities: jest.Mock; getTagAffinities: jest.Mock };
  let users: {
    findByUsername: jest.Mock;
    canViewContentOf: jest.Mock;
    getPublicViewsByIds: jest.Mock;
    filterPublicIds: jest.Mock;
    findPublicUserIds: jest.Mock;
    findVisibleAuthorIds: jest.Mock;
    filterActiveUserIds: jest.Mock;
  };
  let access: { visibleWhere: jest.Mock; canViewPost: jest.Mock; assertAudience: jest.Mock };
  let social: {
    getFollowedIds: jest.Mock;
    getFavoriteIds: jest.Mock;
    getMutualIds: jest.Mock;
  };
  let interactions: { getInteractionInfoFor: jest.Mock };
  let files: { findOwnedByUser: jest.Mock; findManyByIds: jest.Mock; removeUnusedLoose: jest.Mock };
  let storage: jest.Mocked<StorageService>;
  let events: { emit: jest.Mock };

  beforeEach(() => {
    prisma = {
      post: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        create: jest.fn().mockImplementation(async () => postRow()),
        update: jest.fn().mockImplementation(async () => postRow()),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        delete: jest.fn().mockResolvedValue(undefined),
        groupBy: jest.fn().mockResolvedValue([]),
      },
      postMedia: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      postBlock: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      postAudience: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      savedPost: { findMany: jest.fn().mockResolvedValue([]) },
      // Popularidad (`engagementByPostIds`): sin interacciones por defecto.
      $queryRaw: jest.fn().mockResolvedValue([]),
      // Soporta las dos formas que usa el servicio: callback (crear/editar) y arreglo (reorder).
      $transaction: jest.fn(async (arg: unknown) =>
        typeof arg === 'function'
          ? (arg as (tx: unknown) => unknown)(prisma)
          : Promise.all(arg as Promise<unknown>[]),
      ),
    };
    users = {
      findByUsername: jest.fn().mockResolvedValue({ id: AUTHOR_ID, username: 'ada' }),
      canViewContentOf: jest.fn().mockResolvedValue(true),
      getPublicViewsByIds: jest.fn().mockResolvedValue(new Map([[AUTHOR_ID, authorView]])),
      filterPublicIds: jest.fn().mockResolvedValue([]),
      findPublicUserIds: jest.fn().mockResolvedValue([]),
      findVisibleAuthorIds: jest.fn().mockResolvedValue([]),
      filterActiveUserIds: jest.fn(async (ids: string[]) => new Set(ids)),
    };
    access = {
      visibleWhere: jest.fn().mockResolvedValue(VISIBLE),
      canViewPost: jest.fn().mockResolvedValue(true),
      assertAudience: jest.fn(async (_author: string, ids: string[]) => [...new Set(ids)]),
    };
    social = {
      getFollowedIds: jest.fn().mockResolvedValue([]),
      getFavoriteIds: jest.fn().mockResolvedValue([]),
      getMutualIds: jest.fn().mockResolvedValue([]),
    };
    interactions = {
      // Sin interacciones por defecto, igual que el valor vacío real de `PostInteractionsService`.
      getInteractionInfoFor: jest.fn(
        async (postIds: string[]) =>
          new Map(
            postIds.map((id) => [
              id,
              { viewerHasLiked: false, viewerHasSaved: false, likeCount: 0, commentCount: 0 },
            ]),
          ),
      ),
    };
    files = {
      removeUnusedLoose: jest.fn().mockResolvedValue(undefined),
      findOwnedByUser: jest
        .fn()
        .mockResolvedValue([
          { id: 'file-1', type: FileType.IMAGE, key: 'users/a/f/1.png', width: 1600, height: 900 },
        ]),
      findManyByIds: jest
        .fn()
        .mockResolvedValue([
          { id: 'file-1', type: FileType.IMAGE, key: 'users/a/f/1.png', width: 1600, height: 900 },
        ]),
    };
    storage = {
      getSignedDownloadUrl: jest.fn().mockResolvedValue('https://signed.example/download'),
      getSignedDownload: jest.fn().mockResolvedValue({
        url: 'https://signed.example/download',
        expiresAt: new Date('2099-01-01T06:00:00Z'),
      }),
      getSignedUploadUrl: jest.fn(),
      headObject: jest.fn(),
      delete: jest.fn(),
      deleteByPrefix: jest.fn(),
    };
    events = { emit: jest.fn() };
    ranking = {
      getAuthorAffinities: jest.fn().mockResolvedValue(new Map()),
      getTagAffinities: jest.fn().mockResolvedValue(new Map()),
    };

    service = new PostsService(
      prisma as unknown as PrismaService,
      users as unknown as UsersService,
      social as unknown as SocialService,
      interactions as unknown as PostInteractionsService,
      access as unknown as PostAccessService,
      files as unknown as FilesService,
      { get: jest.fn(() => 300) } as unknown as ConfigService,
      storage,
      events as unknown as EventEmitter2,
      ranking as unknown as RankingService,
    );
  });

  describe('create', () => {
    it('normaliza las etiquetas explícitas junto con los hashtags de la descripción', async () => {
      await service.create(AUTHOR_ID, {
        description: 'Mural #Proceso',
        tags: ['Arte'],
        media: [{ fileAssetId: 'file-1' }],
      });

      expect(prisma.post.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ tags: ['arte', 'proceso'] }) }),
      );
    });

    it('entra en la primera posición y empuja las demás', async () => {
      await service.create(AUTHOR_ID, { media: [{ fileAssetId: 'file-1' }] });

      expect(prisma.post.updateMany).toHaveBeenCalledWith({
        where: { authorId: AUTHOR_ID, kind: 'MEDIA' },
        data: { position: { increment: 1 } },
      });
      expect(prisma.post.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ position: 0 }) }),
      );
    });

    it('guarda el orden de los medios según el arreglo recibido', async () => {
      files.findOwnedByUser.mockResolvedValue([
        { id: 'file-2', type: FileType.IMAGE, key: 'k2', width: null, height: null },
        { id: 'file-1', type: FileType.IMAGE, key: 'k1', width: null, height: null },
      ]);

      await service.create(AUTHOR_ID, {
        media: [{ fileAssetId: 'file-2', width: 100, height: 200 }, { fileAssetId: 'file-1' }],
      });

      const { data } = prisma.post.create.mock.calls[0][0];
      expect(data.media.create).toEqual([
        { fileAssetId: 'file-2', order: 0, width: 100, height: 200 },
        { fileAssetId: 'file-1', order: 1, width: null, height: null },
      ]);
    });

    it('rechaza el mismo archivo repetido en la publicación', async () => {
      await expect(
        service.create(AUTHOR_ID, {
          media: [{ fileAssetId: 'file-1' }, { fileAssetId: 'file-1' }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.post.create).not.toHaveBeenCalled();
    });

    it('emite post.created con las etiquetas ya normalizadas', async () => {
      await service.create(AUTHOR_ID, {
        description: '#Tinta',
        media: [{ fileAssetId: 'file-1' }],
      });

      expect(events.emit).toHaveBeenCalledWith(DOMAIN_EVENTS.POST_CREATED, {
        postId: 'post-1',
        authorId: AUTHOR_ID,
        tags: ['tinta'],
      });
    });
  });

  describe('lectura', () => {
    it('incluye likeCount solo cuando el viewer es el autor', async () => {
      prisma.post.findUnique.mockResolvedValue(postRow());

      const own = await service.findOne('post-1', AUTHOR_ID);
      expect(own.likeCount).toBe(0);

      users.getPublicViewsByIds.mockResolvedValue(new Map([[AUTHOR_ID, authorView]]));
      const other = await service.findOne('post-1', VIEWER_ID);
      expect(other).not.toHaveProperty('likeCount');
    });

    // Los contadores/flags sociales no son un valor fijo — vienen de `PostInteractionsService`.
    it('arma viewerHasLiked/viewerHasSaved/likeCount/commentCount con lo que aportan las interacciones', async () => {
      prisma.post.findUnique.mockResolvedValue(postRow());
      interactions.getInteractionInfoFor.mockResolvedValue(
        new Map([
          ['post-1', { viewerHasLiked: true, viewerHasSaved: true, likeCount: 5, commentCount: 2 }],
        ]),
      );

      const post = await service.findOne('post-1', AUTHOR_ID);

      expect(post.viewerHasLiked).toBe(true);
      expect(post.viewerHasSaved).toBe(true);
      expect(post.likeCount).toBe(5);
      expect(post.commentCount).toBe(2);
      expect(interactions.getInteractionInfoFor).toHaveBeenCalledWith(['post-1'], AUTHOR_ID);
    });

    it('firma la URL de cada medio y anuncia su vencimiento', async () => {
      prisma.post.findUnique.mockResolvedValue(postRow());

      const post = await service.findOne('post-1', AUTHOR_ID);

      expect(storage.getSignedDownload).toHaveBeenCalledWith('users/a/f/1.png');
      expect(post.media![0]).toEqual(
        expect.objectContaining({
          type: FileType.IMAGE,
          url: 'https://signed.example/download',
          width: 800,
          height: 600,
        }),
      );
      expect(post.media![0].expiresAt.getTime()).toBeGreaterThan(Date.now());
    });

    // Las dimensiones son del archivo de biblioteca; el post solo las pisa si el cliente manda
    // las suyas (decisión del dueño: "archivo, con override del cliente").
    it('hereda las dimensiones del archivo cuando el medio no las trae', async () => {
      prisma.post.findUnique.mockResolvedValue(
        postRow({
          media: [
            {
              id: 'media-1',
              postId: 'post-1',
              fileAssetId: 'file-1',
              order: 0,
              width: null,
              height: null,
            },
          ],
        }),
      );

      const post = await service.findOne('post-1', AUTHOR_ID);

      expect(post.media![0]).toEqual(expect.objectContaining({ width: 1600, height: 900 }));
    });

    it('el override del medio gana sobre las del archivo', async () => {
      prisma.post.findUnique.mockResolvedValue(postRow());

      const post = await service.findOne('post-1', AUTHOR_ID);

      expect(post.media![0]).toEqual(expect.objectContaining({ width: 800, height: 600 }));
    });

    it('404 si la publicación no existe', async () => {
      prisma.post.findUnique.mockResolvedValue(null);
      await expect(service.findOne('post-x', VIEWER_ID)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('un post oculto por moderación es 404 para los demás y visible (con aviso) para su autor', async () => {
      prisma.post.findUnique.mockResolvedValue(
        postRow({ hiddenAt: new Date('2026-12-12T00:00:00Z'), hiddenReason: 'spam' }),
      );
      await expect(service.findOne('post-1', VIEWER_ID)).rejects.toBeInstanceOf(NotFoundException);
      const own = await service.findOne('post-1', AUTHOR_ID);
      expect(own.hidden).toEqual({ at: new Date('2026-12-12T00:00:00Z'), reason: 'spam' });
    });

    it('403 si el perfil del autor es privado para el viewer', async () => {
      prisma.post.findUnique.mockResolvedValue(postRow());
      users.canViewContentOf.mockResolvedValue(false);
      await expect(service.findOne('post-1', VIEWER_ID)).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('findByUsername', () => {
    it('devuelve la página en el orden curado y sin cursor cuando no hay más', async () => {
      prisma.post.findMany.mockResolvedValue([postRow()]);

      const page = await service.findByUsername('ada', VIEWER_ID, { limit: 2 });

      expect(prisma.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: [{ position: 'asc' }, { id: 'asc' }], take: 3 }),
      );
      expect(page.items).toHaveLength(1);
      expect(page.nextCursor).toBeNull();
    });

    it('devuelve nextCursor cuando hay una página más y reanuda después de esa marca', async () => {
      prisma.post.findMany.mockResolvedValue([
        postRow({ id: 'post-1', position: 0 }),
        postRow({ id: 'post-2', position: 1 }),
      ]);

      const page = await service.findByUsername('ada', VIEWER_ID, { limit: 1 });
      expect(page.items).toHaveLength(1);
      expect(page.nextCursor).not.toBeNull();

      await service.findByUsername('ada', VIEWER_ID, { cursor: page.nextCursor!, limit: 1 });
      expect(prisma.post.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: [{ position: { gt: 0 } }, { position: 0, id: { gt: 'post-1' } }],
          }),
        }),
      );
    });

    it('400 si el cursor es basura', async () => {
      await expect(
        service.findByUsername('ada', VIEWER_ID, { cursor: 'no-es-base64-json' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('403 si el perfil es privado para el viewer', async () => {
      users.canViewContentOf.mockResolvedValue(false);
      await expect(service.findByUsername('ada', VIEWER_ID, {})).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    // Fase 4.6: el tab Publicaciones no debe mostrar notas — tienen su propio listado.
    it('filtra kind: MEDIA para no mezclar notas en el tab Publicaciones', async () => {
      prisma.post.findMany.mockResolvedValue([postRow()]);
      await service.findByUsername('ada', VIEWER_ID, {});
      expect(prisma.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ kind: 'MEDIA' }) }),
      );
    });
  });

  // Fase 4.6: mismo patrón de paginación que `findByUsername`, pero por `createdAt` descendente
  // (las notas no tienen orden curado) y filtrando `kind: NOTE`.
  describe('findNotesByUsername', () => {
    it('lista por createdAt descendente filtrando kind: NOTE', async () => {
      prisma.post.findMany.mockResolvedValue([noteRow()]);

      const page = await service.findNotesByUsername('ada', VIEWER_ID, { limit: 2 });

      expect(prisma.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ kind: 'NOTE' }),
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
      );
      expect(page.items).toHaveLength(1);
      expect(page.items[0].kind).toBe('NOTE');
    });

    it('403 si el perfil es privado para el viewer', async () => {
      users.canViewContentOf.mockResolvedValue(false);
      await expect(service.findNotesByUsername('ada', VIEWER_ID, {})).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  describe('reorder', () => {
    it('persiste el índice del arreglo como position', async () => {
      prisma.post.findMany.mockResolvedValue([{ id: 'post-1' }, { id: 'post-2' }]);

      const result = await service.reorder(AUTHOR_ID, { orderedIds: ['post-2', 'post-1'] });

      expect(result).toEqual({ reordered: true });
      expect(prisma.post.update).toHaveBeenCalledWith({
        where: { id: 'post-2' },
        data: { position: 0 },
      });
      expect(prisma.post.update).toHaveBeenCalledWith({
        where: { id: 'post-1' },
        data: { position: 1 },
      });
    });

    it('400 si la lista no es exactamente el conjunto de posts del usuario', async () => {
      prisma.post.findMany.mockResolvedValue([{ id: 'post-1' }, { id: 'post-2' }]);

      await expect(service.reorder(AUTHOR_ID, { orderedIds: ['post-1'] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(
        service.reorder(AUTHOR_ID, { orderedIds: ['post-1', 'post-1'] }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    // Fase 4.6: `owned` solo trae MEDIA, así que el id de una nota nunca calza con el conjunto
    // esperado — mismo 400 que cualquier otro desajuste, sin código especial para notas.
    it('400 si orderedIds trae el id de una nota', async () => {
      prisma.post.findMany.mockResolvedValue([{ id: 'post-1' }]);

      await expect(
        service.reorder(AUTHOR_ID, { orderedIds: ['post-1', 'note-1'] }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { authorId: AUTHOR_ID, kind: 'MEDIA', deletedAt: null },
        }),
      );
    });
  });

  describe('update y remove', () => {
    it('reemplaza la lista completa de medios cuando viene `media`', async () => {
      prisma.post.findUnique.mockResolvedValue(postRow());

      await service.update('post-1', AUTHOR_ID, { media: [{ fileAssetId: 'file-1' }] });

      expect(prisma.postMedia.deleteMany).toHaveBeenCalledWith({ where: { postId: 'post-1' } });
      expect(prisma.post.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            media: { create: [{ fileAssetId: 'file-1', order: 0, width: null, height: null }] },
          }),
        }),
      );
    });

    it('no toca los medios si el body no los trae', async () => {
      prisma.post.findUnique.mockResolvedValue(postRow());

      await service.update('post-1', AUTHOR_ID, { description: 'Nueva #tinta' });

      expect(prisma.postMedia.deleteMany).not.toHaveBeenCalled();
      expect(prisma.post.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ tags: ['tinta'] }) }),
      );
    });

    it('403 al editar o borrar una publicación ajena', async () => {
      prisma.post.findUnique.mockResolvedValue(postRow({ authorId: 'otro' }));

      await expect(service.update('post-1', AUTHOR_ID, {})).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(service.remove('post-1', AUTHOR_ID)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('manda la publicación propia a la papelera: soft delete, avisos limpios y archivos intactos', async () => {
      prisma.post.findUnique.mockResolvedValue(postRow());
      await service.remove('post-1', AUTHOR_ID);
      expect(prisma.post.update).toHaveBeenCalledWith({
        where: { id: 'post-1' },
        data: { deletedAt: expect.any(Date) },
      });
      expect(prisma.post.delete).not.toHaveBeenCalled();
      expect(events.emit).toHaveBeenCalledWith(DOMAIN_EVENTS.POST_DELETED, { postId: 'post-1' });
      // Los archivos sueltos solo se borran en la purga, para poder restaurar.
      expect(files.removeUnusedLoose).not.toHaveBeenCalled();
    });

    it('404 al borrar o editar algo que ya está en la papelera', async () => {
      prisma.post.findUnique.mockResolvedValue(postRow({ deletedAt: new Date() }));
      await expect(service.remove('post-1', AUTHOR_ID)).rejects.toBeInstanceOf(NotFoundException);
    });

    // Fase 4.6: el cuerpo de una nota es otro; `PATCH /api/posts/notes/:id` es su endpoint.
    it('400 si el PATCH genérico manda media sobre una nota', async () => {
      prisma.post.findUnique.mockResolvedValue(noteRow());

      await expect(
        service.update('note-1', AUTHOR_ID, { media: [{ fileAssetId: 'file-1' }] }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  // Fase 4.6: una nota es un `Post` con `kind: NOTE`. Estas pruebas cubren lo que le es propio
  // (validación de bloques, fusión de etiquetas, reemplazo de la lista al editar); el resto
  // (visibilidad, interacciones) ya está cubierto arriba porque comparte el mismo camino.
  describe('notas', () => {
    const paragraphBlock = { type: 'PARAGRAPH', text: 'Cuerpo de la nota #arte' };

    it('crea la nota con kind NOTE y fusiona los hashtags del título y los bloques', async () => {
      prisma.post.create.mockResolvedValueOnce(noteRow());

      await service.createNote(AUTHOR_ID, {
        title: 'Sobre el #proceso',
        blocks: [paragraphBlock] as never,
      });

      expect(prisma.post.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            kind: 'NOTE',
            title: 'Sobre el #proceso',
            tags: ['proceso', 'arte'],
          }),
        }),
      );
    });

    it('no incrementa la posición de las publicaciones MEDIA del autor', async () => {
      prisma.post.create.mockResolvedValueOnce(noteRow());
      await service.createNote(AUTHOR_ID, { title: 'Título', blocks: [paragraphBlock] as never });
      expect(prisma.post.updateMany).not.toHaveBeenCalled();
    });

    it('400 si un bloque IMAGE no trae fileAssetId (delegado a assertBlocksAreValid)', async () => {
      await expect(
        service.createNote(AUTHOR_ID, {
          title: 'Título',
          blocks: [{ type: 'IMAGE' }] as never,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.post.create).not.toHaveBeenCalled();
    });

    it('400 si la portada o una imagen de bloque no es de tipo IMAGE', async () => {
      files.findOwnedByUser.mockResolvedValueOnce([
        { id: 'file-1', type: FileType.VIDEO, key: 'users/a/f/1.mp4', width: null, height: null },
      ]);

      await expect(
        service.createNote(AUTHOR_ID, {
          title: 'Título',
          coverFileAssetId: 'file-1',
          blocks: [paragraphBlock] as never,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('404/403 de la biblioteca se propagan tal cual (findOwnedByUser)', async () => {
      files.findOwnedByUser.mockRejectedValueOnce(new NotFoundException());
      await expect(
        service.createNote(AUTHOR_ID, {
          title: 'Título',
          blocks: [{ type: 'IMAGE', fileAssetId: 'ajeno' }] as never,
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('edita el título y reemplaza la lista completa de bloques', async () => {
      prisma.post.findUnique.mockResolvedValue(noteRow());
      prisma.post.update.mockResolvedValueOnce(noteRow({ title: 'Editado' }));

      await service.updateNote('note-1', AUTHOR_ID, {
        title: 'Editado',
        blocks: [paragraphBlock] as never,
      });

      expect(prisma.postBlock.deleteMany).toHaveBeenCalledWith({ where: { postId: 'note-1' } });
      expect(prisma.post.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            title: 'Editado',
            blocks: {
              create: [
                {
                  position: 0,
                  type: 'PARAGRAPH',
                  text: paragraphBlock.text,
                  fileAssetId: null,
                  caption: null,
                },
              ],
            },
          }),
        }),
      );
    });

    it('no toca los bloques si el body no los trae', async () => {
      prisma.post.findUnique.mockResolvedValue(noteRow());
      await service.updateNote('note-1', AUTHOR_ID, { title: 'Solo el título' });
      expect(prisma.postBlock.deleteMany).not.toHaveBeenCalled();
    });

    it('400 al llamar updateNote sobre una publicación MEDIA', async () => {
      prisma.post.findUnique.mockResolvedValue(postRow());
      await expect(service.updateNote('post-1', AUTHOR_ID, { title: 'x' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('403 al editar una nota ajena', async () => {
      prisma.post.findUnique.mockResolvedValue(noteRow({ authorId: 'otro' }));
      await expect(service.updateNote('note-1', AUTHOR_ID, { title: 'x' })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    // La forma de respuesta: `kind: NOTE` omite `media`/`position` y trae title/excerpt/blocks.
    it('la respuesta de una nota trae title/excerpt/blocks y omite media/position', async () => {
      prisma.post.findUnique.mockResolvedValue(noteRow());

      const post = await service.findOne('note-1', AUTHOR_ID);

      expect(post.kind).toBe('NOTE');
      expect(post.title).toBe('Sobre el proceso');
      expect(post.excerpt).toBe('Hola mundo');
      expect(post.blocks).toEqual([
        expect.objectContaining({ position: 0, type: 'PARAGRAPH', text: 'Hola mundo' }),
      ]);
      expect(post.media).toBeUndefined();
      expect(post.position).toBeUndefined();
    });
  });

  /** `where` de cada lectura de escaneo del feed (las de hidratación llevan `id`, no `select`). */
  function scanWheres() {
    return prisma.post.findMany.mock.calls
      .filter(([args]) => args.select)
      .map(([args]) => args.where);
  }

  // El algoritmo del home está especificado al detalle en `docs/API-CONTRACTS.md`: estas
  // pruebas son la traducción literal de esa especificación (v2: afinidad + popularidad).
  describe('home feed v2', () => {
    const HOUR = 60 * 60 * 1000;
    const base = new Date('2026-09-01T12:00:00.000Z');

    /** Un post de `authorId` creado `hoursAgo` horas antes de la marca base. */
    function feedPost(id: string, authorId: string, hoursAgo: number, tags: string[] = []) {
      return postRow({ id, authorId, tags, createdAt: new Date(base.getTime() - hoursAgo * HOUR) });
    }

    /** Simula la BD: filtra por autores, aplica la posición (`createdAt`/`id`) y ordena. */
    function fakeDb(rows: ReturnType<typeof postRow>[]) {
      prisma.post.findMany.mockImplementation(
        async (args: {
          where: { id?: { in: string[] }; AND?: Record<string, unknown>[] };
          take: number;
        }) => {
          // Hidratación de la página: `where: { id: { in } }`.
          if (args.where.id) {
            return rows.filter((row) => args.where.id!.in.includes(row.id as string));
          }
          const and = args.where.AND!;
          const authorIn = (and[0] as { authorId: { in: string[] } }).authorId.in;
          const position = and[2] as {
            createdAt?: { lte: Date };
            OR?: [{ createdAt: { lt: Date } }, { createdAt: Date; id: { lt: string } }];
          };
          return rows
            .filter((row) => authorIn.includes(row.authorId as string))
            .filter((row) => {
              const created = row.createdAt as Date;
              if (position.createdAt) return created <= position.createdAt.lte;
              if (position.OR) {
                const [lt, tie] = position.OR;
                return (
                  created < lt.createdAt.lt ||
                  (created.getTime() === tie.createdAt.getTime() && (row.id as string) < tie.id.lt)
                );
              }
              return true;
            })
            .sort(
              (a, b) =>
                (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime() ||
                ((b.id as string) < (a.id as string) ? -1 : 1),
            )
            .slice(0, args.take);
        },
      );
    }

    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(base);
      users.getPublicViewsByIds.mockImplementation(
        async (ids: string[]) =>
          new Map(ids.map((id) => [id, { ...authorView, id, username: id }])),
      );
    });

    afterEach(() => jest.useRealTimers());

    function follow(ids: string[], favorites: string[] = []) {
      social.getFollowedIds.mockResolvedValue(ids);
      social.getFavoriteIds.mockResolvedValue(favorites);
      users.filterPublicIds.mockResolvedValue(ids);
    }

    it('mezcla 4:1 — la quinta posición viene de descubrimiento', async () => {
      follow(['seguido']);
      users.findPublicUserIds.mockResolvedValue(['ajeno']);
      fakeDb([
        ...[1, 2, 3, 4, 5, 6].map((n) => feedPost(`s${n}`, 'seguido', n)),
        ...[1, 2].map((n) => feedPost(`d${n}`, 'ajeno', n)),
      ]);

      const page = await service.getHomeFeed(VIEWER_ID, { limit: 5 });

      expect(page.items.map((item) => item.id)).toEqual(['s1', 's2', 's3', 's4', 'd1']);
    });

    it('un favorito flota como si fuera 12 h más nuevo', async () => {
      follow(['favorito', 'normal'], ['favorito']);
      fakeDb([feedPost('fav', 'favorito', 10), feedPost('nue', 'normal', 3)]);

      const page = await service.getHomeFeed(VIEWER_ID, { limit: 5 });

      // Sin boost ganaría `nue` (3 h) sobre `fav` (10 h); con las 12 h de favorito, no.
      expect(page.items.map((item) => item.id)).toEqual(['fav', 'nue']);
    });

    it('la afinidad hacia el autor sube un post viejo sobre uno nuevo sin ella', async () => {
      follow(['cercano', 'lejano']);
      ranking.getAuthorAffinities.mockResolvedValue(new Map([['cercano', 30]]));
      fakeDb([feedPost('viejo', 'cercano', 20), feedPost('nuevo', 'lejano', 2)]);

      const page = await service.getHomeFeed(VIEWER_ID, { limit: 5 });

      expect(page.items.map((item) => item.id)).toEqual(['viejo', 'nuevo']);
      expect(ranking.getAuthorAffinities).toHaveBeenCalledWith(
        VIEWER_ID,
        expect.arrayContaining(['cercano', 'lejano']),
        base,
      );
    });

    it('la afinidad nunca sube un post más de 96 h', async () => {
      follow([]);
      users.findPublicUserIds.mockResolvedValue(['a', 'b']);
      ranking.getAuthorAffinities.mockResolvedValue(new Map([['a', 500]]));
      ranking.getTagAffinities.mockResolvedValue(new Map([['arte', 500]]));
      prisma.$queryRaw.mockResolvedValue([
        { postId: 'tope', likes: 9999, comments: 9999, saves: 9999 },
        { postId: 'casi', likes: 9999, comments: 9999, saves: 9999 },
      ]);
      fakeDb([
        feedPost('fresco', 'b', 5),
        feedPost('casi', 'a', 100, ['arte']), // 100 h − 96 h = 4 h efectivas → gana a 'fresco'
        feedPost('tope', 'a', 102, ['arte']), // 102 h − 96 h = 6 h → pierde con 'fresco' (5 h)
      ]);

      const page = await service.getHomeFeed(VIEWER_ID, { limit: 5 });

      expect(page.items.map((item) => item.id)).toEqual(['casi', 'fresco', 'tope']);
    });

    it('la popularidad (E=63 → 24 h) y las etiquetas afines suben el descubrimiento', async () => {
      follow([]);
      users.findPublicUserIds.mockResolvedValue(['a', 'b']);
      ranking.getTagAffinities.mockResolvedValue(new Map([['arte', 10]]));
      prisma.$queryRaw.mockResolvedValue([{ postId: 'popular', likes: 63, comments: 0, saves: 0 }]);
      fakeDb([
        feedPost('plano', 'a', 5),
        feedPost('popular', 'b', 20), // 24 h de popularidad → 20 − 24 = −4 h
        feedPost('tematico', 'a', 12, ['arte']), // 10 h de etiqueta → 2 h
      ]);

      const page = await service.getHomeFeed(VIEWER_ID, { limit: 5 });

      expect(page.items.map((item) => item.id)).toEqual(['popular', 'tematico', 'plano']);
    });

    it('un seguido privado sin follow mutuo no entra al home', async () => {
      social.getFollowedIds.mockResolvedValue(['privado']);
      users.filterPublicIds.mockResolvedValue([]); // no es público
      social.getMutualIds.mockResolvedValue([]); // ni mutuo
      users.findPublicUserIds.mockResolvedValue([]);

      const page = await service.getHomeFeed(VIEWER_ID, { limit: 5 });

      expect(page.items).toEqual([]);
      expect(page.nextCursor).toBeNull();
      // El privado no aporta: solo se consultan las publicaciones del propio viewer.
      expect(prisma.post.findMany).toHaveBeenCalledTimes(1);
      expect(scanWheres()[0].AND[0]).toEqual({ authorId: { in: [VIEWER_ID] }, hiddenAt: null });
    });

    it('el ranking no abre candidatos: toda lectura lleva visibleWhere y hiddenAt nulo', async () => {
      follow(['seguido']);
      users.findPublicUserIds.mockResolvedValue(['ajeno']);
      ranking.getAuthorAffinities.mockResolvedValue(new Map([['ajeno', 48]]));
      fakeDb([feedPost('s1', 'seguido', 1), feedPost('d1', 'ajeno', 1)]);

      await service.getHomeFeed(VIEWER_ID, { limit: 5 });

      expect(scanWheres()).toHaveLength(2);
      for (const where of scanWheres()) {
        expect(where.AND[0].hiddenAt).toBeNull();
        expect(where.AND[1]).toEqual(VISIBLE);
      }
    });

    it('incluye las publicaciones propias del viewer (como Instagram)', async () => {
      social.getFollowedIds.mockResolvedValue([]);
      users.filterPublicIds.mockResolvedValue([]);
      social.getMutualIds.mockResolvedValue([]);
      users.findPublicUserIds.mockResolvedValue([]);

      await service.getHomeFeed(VIEWER_ID, { limit: 5 });

      expect(scanWheres()[0].AND[0]).toEqual({ authorId: { in: [VIEWER_ID] }, hiddenAt: null });
    });

    it('un seguido privado con follow mutuo sí entra', async () => {
      social.getFollowedIds.mockResolvedValue(['privado']);
      users.filterPublicIds.mockResolvedValue([]);
      social.getMutualIds.mockResolvedValue(['privado']);
      users.findPublicUserIds.mockResolvedValue([]);
      fakeDb([feedPost('p1', 'privado', 1)]);

      const page = await service.getHomeFeed(VIEWER_ID, { limit: 5 });

      expect(page.items.map((item) => item.id)).toEqual(['p1']);
    });

    it('el descubrimiento excluye al viewer y a quienes ya sigue', async () => {
      follow(['seguido']);
      users.findPublicUserIds.mockResolvedValue([]);

      await service.getHomeFeed(VIEWER_ID, { limit: 5 });

      expect(users.findPublicUserIds).toHaveBeenCalledWith([VIEWER_ID, 'seguido']);
    });

    it('el cursor reanuda cada stream después de su marca (el sin marca arranca de cero)', async () => {
      follow(['seguido']);
      users.findPublicUserIds.mockResolvedValue(['ajeno']);
      fakeDb([
        feedPost('s1', 'seguido', 1),
        feedPost('s2', 'seguido', 2),
        feedPost('d1', 'ajeno', 1),
        feedPost('d2', 'ajeno', 2),
      ]);

      const first = await service.getHomeFeed(VIEWER_ID, { limit: 1 });
      expect(first.nextCursor).not.toBeNull();

      prisma.post.findMany.mockClear();
      await service.getHomeFeed(VIEWER_ID, { cursor: first.nextCursor!, limit: 1 });

      const call = (author: string) =>
        scanWheres().find((where) => where.AND[0].authorId.in.includes(author))!.AND[2];
      // Seguidos reanuda tras `s1` (marca por `rankAt`); descubrimiento no aportó nada: sin marca.
      const after = new Date(base.getTime() - 1 * HOUR);
      expect(call('seguido').OR[0]).toEqual({ createdAt: { lt: after } });
      expect(call('seguido').OR[1]).toEqual({ createdAt: after, id: { lt: 's1' } });
      expect(call('ajeno')).toEqual({});
    });

    it('paginar hasta el final no repite ni pierde posts (estado estable)', async () => {
      follow(['a', 'b'], ['b']);
      users.findPublicUserIds.mockResolvedValue(['c', 'd']);
      ranking.getAuthorAffinities.mockImplementation(
        async (_viewer: string, ids: string[]) =>
          new Map(ids.filter((id) => id === 'a' || id === 'd').map((id) => [id, 20])),
      );
      const rows = Array.from({ length: 40 }, (_, n) =>
        feedPost(`p${String(n).padStart(2, '0')}`, ['a', 'b', 'c', 'd'][n % 4], n * 3),
      );
      fakeDb(rows);

      const seen: string[] = [];
      let cursor: string | undefined;
      for (let guard = 0; guard < 40; guard += 1) {
        const page = await service.getHomeFeed(VIEWER_ID, { limit: 7, cursor });
        seen.push(...page.items.map((item) => item.id));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }

      expect(new Set(seen).size).toBe(seen.length);
      expect(seen.sort()).toEqual(rows.map((row) => row.id as string).sort());
    });

    it('sin más candidatos, la página sale corta y sin cursor', async () => {
      follow(['seguido']);
      users.findPublicUserIds.mockResolvedValue([]);
      fakeDb([feedPost('s1', 'seguido', 1)]);

      const page = await service.getHomeFeed(VIEWER_ID, { limit: 20 });

      expect(page.items).toHaveLength(1);
      expect(page.nextCursor).toBeNull();
    });

    it('400 si el cursor es basura', async () => {
      await expect(
        service.getHomeFeed(VIEWER_ID, { cursor: 'no-es-un-cursor' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('recolector: para tras el lote en que nada sin leer puede superar la página', async () => {
      follow(['seguido']);
      users.findPublicUserIds.mockResolvedValue([]);
      fakeDb(Array.from({ length: 2000 }, (_, n) => feedPost(`p${n}`, 'seguido', n + 1)));

      const page = await service.getHomeFeed(VIEWER_ID, { limit: 20 });

      // 100 filas ya cubren >21 ítems 96 h por encima de lo no leído (edad 100 h − 96 h = 4 h)?
      // No: solo 3 → pide el segundo lote; con 200 filas (edad 200 h) ya hay 100 > 21.
      expect(scanWheres()).toHaveLength(2);
      expect(page.items).toHaveLength(20);
    });

    it('recolector: con la página vacía sigue leyendo más allá del tope (sin páginas vacías)', async () => {
      follow(['seguido', 'afin']);
      users.findPublicUserIds.mockResolvedValue([]);
      ranking.getAuthorAffinities.mockResolvedValue(new Map([['afin', 40]]));
      // 1200 posts de `afin` (createdAt −60 h, rankAt −20 h) van **antes** de la marca y se
      // descartan; 3 de `seguido` (−70 h) sí van después. Sin ítems al llegar a 1000 filas, el
      // recolector sigue hasta el tope duro y los encuentra en la misma página.
      const rows = [
        ...Array.from({ length: 1200 }, (_, n) =>
          feedPost(`a${String(n).padStart(4, '0')}`, 'afin', 60),
        ),
        ...[1, 2, 3].map((n) => feedPost(`s${n}`, 'seguido', 70)),
      ];
      fakeDb(rows);
      const mark = [new Date(base.getTime() - 30 * HOUR).toISOString(), 'zzz'];
      const cursor = Buffer.from(JSON.stringify({ s: mark, d: null })).toString('base64url');

      const first = await service.getHomeFeed(VIEWER_ID, { limit: 20, cursor });
      expect(first.items.map((item) => item.id).sort()).toEqual(['s1', 's2', 's3']);
      expect(first.nextCursor).toBeNull();
    });

    it('recolector: cortado por el tope con algún ítem, emite cursor y avanza', async () => {
      follow(['seguido', 'afin']);
      users.findPublicUserIds.mockResolvedValue([]);
      ranking.getAuthorAffinities.mockResolvedValue(new Map([['afin', 40]]));
      // `k` (−31 h) va después de la marca y se lee primero; luego 1200 de `afin` descartados: el
      // escaneo corta en 1000 con un solo ítem. La página trae `k` y un cursor no nulo.
      const rows = [
        feedPost('k', 'seguido', 31),
        ...Array.from({ length: 1200 }, (_, n) =>
          feedPost(`a${String(n).padStart(4, '0')}`, 'afin', 60),
        ),
        ...[1, 2, 3].map((n) => feedPost(`s${n}`, 'seguido', 70)),
      ];
      fakeDb(rows);
      const mark = [new Date(base.getTime() - 30 * HOUR).toISOString(), 'zzz'];
      const cursor = Buffer.from(JSON.stringify({ s: mark, d: null })).toString('base64url');

      const first = await service.getHomeFeed(VIEWER_ID, { limit: 20, cursor });
      expect(first.items.map((item) => item.id)).toEqual(['k']);
      expect(first.nextCursor).not.toBeNull();

      const second = await service.getHomeFeed(VIEWER_ID, { limit: 20, cursor: first.nextCursor! });
      expect(second.items.map((item) => item.id).sort()).toEqual(['s1', 's2', 's3']);
      expect(second.nextCursor).toBeNull();
    });

    it('recolector: nunca escanea más de 1000 filas por stream (tope documentado)', async () => {
      follow(['seguido']);
      users.findPublicUserIds.mockResolvedValue([]);
      // Todas con el mismo `createdAt`: nunca superan la cota y el escaneo llega al tope.
      fakeDb(Array.from({ length: 3000 }, (_, n) => feedPost(`p${n}`, 'seguido', 1)));

      await service.getHomeFeed(VIEWER_ID, { limit: 20 });

      expect(scanWheres()).toHaveLength(10);
    });
  });

  describe('popularidad por lote', () => {
    it('engagementByPostIds consulta una sola vez y mapea los conteos', async () => {
      prisma.$queryRaw.mockResolvedValue([{ postId: 'p1', likes: 2, comments: 1, saves: 3 }]);
      const result = await service.engagementByPostIds(['p1', 'p2']);
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      expect(result.get('p1')).toEqual({ likes: 2, comments: 1, saves: 3 });
      expect(result.has('p2')).toBe(false);
    });

    it('la consulta excluye al autor y los comentarios ocultos', async () => {
      await service.engagementByPostIds(['p1']);
      const sql = (prisma.$queryRaw.mock.calls[0][0] as string[]).join('?');
      expect(sql).toContain('l."userId" <> p."authorId"');
      expect(sql).toContain('s."userId" <> p."authorId"');
      expect(sql).toContain('c."authorId" <> p."authorId"');
      expect(sql).toContain('c."hiddenAt" IS NULL');
    });

    it('sin ids no consulta', async () => {
      expect((await service.engagementByPostIds([])).size).toBe(0);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });
  });

  describe('explore y búsqueda (Fase 9, orden v2)', () => {
    const HOUR = 60 * 60 * 1000;
    const base = new Date('2026-09-10T12:00:00.000Z');

    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(base);
      users.getPublicViewsByIds.mockImplementation(
        async (ids: string[]) =>
          new Map(ids.map((id) => [id, { ...authorView, id, username: id }])),
      );
    });
    afterEach(() => jest.useRealTimers());

    it('explore excluye al viewer y a sus seguidos, y solo trae MEDIA con medios', async () => {
      social.getFollowedIds.mockResolvedValue(['seguido']);
      users.findPublicUserIds.mockResolvedValue(['ajeno']);

      await service.explore(VIEWER_ID, {});

      expect(users.findPublicUserIds).toHaveBeenCalledWith([VIEWER_ID, 'seguido']);
      const where = scanWheres()[0];
      expect(where.AND[0]).toMatchObject({
        authorId: { in: ['ajeno'] },
        kind: 'MEDIA',
        media: { some: {} },
        hiddenAt: null,
      });
      expect(where.AND[1]).toEqual(VISIBLE);
    });

    it('explore ordena por rankAt: afinidad y popularidad pesan sobre la fecha', async () => {
      users.findPublicUserIds.mockResolvedValue(['ajeno']);
      ranking.getAuthorAffinities.mockResolvedValue(new Map([['afin', 40]]));
      prisma.$queryRaw.mockResolvedValue([{ postId: 'pop', likes: 7, comments: 0, saves: 0 }]);
      prisma.post.findMany.mockResolvedValue([
        postRow({ id: 'nuevo', authorId: 'otro', createdAt: new Date(base.getTime() - 1 * HOUR) }),
        postRow({ id: 'pop', authorId: 'otro', createdAt: new Date(base.getTime() - 10 * HOUR) }), // +12 h
        postRow({ id: 'afin', authorId: 'afin', createdAt: new Date(base.getTime() - 30 * HOUR) }), // +40 h
      ]);

      const page = await service.explore(VIEWER_ID, {});

      expect(page.items.map((item) => item.id)).toEqual(['afin', 'pop', 'nuevo']);
    });

    it('explore pagina por la marca (rankAt, id) y devuelve nextCursor solo si hay más', async () => {
      users.findPublicUserIds.mockResolvedValue(['ajeno']);
      const rows = [1, 2, 3].map((n) =>
        postRow({
          id: `p${n}`,
          authorId: AUTHOR_ID,
          createdAt: new Date(base.getTime() - n * HOUR),
        }),
      );
      prisma.post.findMany.mockResolvedValue(rows);

      const first = await service.explore(VIEWER_ID, { limit: 2 });
      expect(first.items.map((item) => item.id)).toEqual(['p1', 'p2']);
      expect(first.nextCursor).not.toBeNull();

      await service.explore(VIEWER_ID, { limit: 2, cursor: first.nextCursor! });
      const position = scanWheres()[1].AND[2];
      expect(position.OR[0]).toEqual({ createdAt: { lt: rows[1].createdAt } });

      // Con la marca de la primera página, solo queda p3 (p1 y p2 no son estrictamente menores).
      prisma.post.findMany.mockResolvedValue(rows);
      const second = await service.explore(VIEWER_ID, { limit: 2, cursor: first.nextCursor! });
      expect(second.items.map((item) => item.id)).toEqual(['p3']);
      expect(second.nextCursor).toBeNull();
    });

    it('search restringe a los autores visibles y no consulta si no hay ninguno', async () => {
      users.findVisibleAuthorIds.mockResolvedValue([]);
      await expect(service.search(VIEWER_ID, 'posts', 'arte', {})).resolves.toEqual({
        items: [],
        nextCursor: null,
      });
      expect(prisma.post.findMany).not.toHaveBeenCalled();

      users.findVisibleAuthorIds.mockResolvedValue(['pub', VIEWER_ID]);
      await service.search(VIEWER_ID, 'posts', 'Arte', {});
      const where = scanWheres()[0].AND[0];
      expect(where.authorId).toEqual({ in: ['pub', VIEWER_ID] });
      expect(where.kind).toBe('MEDIA');
      expect(where.hiddenAt).toBeNull();
      expect(scanWheres()[0].AND[1]).toEqual(VISIBLE);
      expect(where.OR).toEqual([
        { description: { contains: 'Arte', mode: 'insensitive' } },
        { tags: { has: 'arte' } },
      ]);
    });

    it('search de notas mira título, texto de bloques y etiquetas', async () => {
      users.findVisibleAuthorIds.mockResolvedValue(['pub']);
      await service.search(VIEWER_ID, 'notes', 'proceso creativo', {});
      const where = scanWheres()[0].AND[0];
      expect(where.kind).toBe('NOTE');
      expect(where.OR).toEqual([
        { title: { contains: 'proceso creativo', mode: 'insensitive' } },
        { blocks: { some: { text: { contains: 'proceso creativo', mode: 'insensitive' } } } },
      ]);
    });

    it('search ordena con el rankAt de D (etiquetas afines suben el resultado)', async () => {
      users.findVisibleAuthorIds.mockResolvedValue(['pub']);
      ranking.getTagAffinities.mockResolvedValue(new Map([['acuarela', 20]]));
      prisma.post.findMany.mockResolvedValue([
        postRow({ id: 'nuevo', authorId: 'pub', createdAt: new Date(base.getTime() - 2 * HOUR) }),
        postRow({
          id: 'tema',
          authorId: 'pub',
          tags: ['acuarela'],
          createdAt: new Date(base.getTime() - 15 * HOUR),
        }),
      ]);
      const page = await service.search(VIEWER_ID, 'posts', 'agua', {});
      expect(page.items.map((item) => item.id)).toEqual(['tema', 'nuevo']);
    });

    it('#etiqueta busca solo por etiqueta; "#" suelto no devuelve nada', async () => {
      users.findVisibleAuthorIds.mockResolvedValue(['pub']);
      await service.search(VIEWER_ID, 'posts', '#Acuarela', {});
      expect(scanWheres()[0].AND[0].tags).toEqual({ has: 'acuarela' });

      prisma.post.findMany.mockClear();
      const empty = await service.search(VIEWER_ID, 'posts', '#', {});
      expect(empty.items).toEqual([]);
      expect(prisma.post.findMany).not.toHaveBeenCalled();
    });
  });

  describe('privacidad por nota', () => {
    it('detalle: sin acceso a la nota responde 404 (no revela que existe)', async () => {
      prisma.post.findUnique.mockResolvedValue(noteRow({ visibility: 'FOLLOWERS' }));
      access.canViewPost.mockResolvedValue(false);
      await expect(service.findOne('note-1', VIEWER_ID)).rejects.toBeInstanceOf(NotFoundException);
      expect(access.canViewPost).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'note-1', visibility: 'FOLLOWERS' }),
        VIEWER_ID,
      );
    });

    it('detalle: una publicación en la papelera es 404 para todos', async () => {
      prisma.post.findUnique.mockResolvedValue(postRow({ deletedAt: new Date() }));
      await expect(service.findOne('post-1', AUTHOR_ID)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('las listas aplican visibleWhere (perfil, notas, búsqueda, explore, home)', async () => {
      await service.findNotesByUsername('ada', VIEWER_ID, {});
      await service.findByUsername('ada', VIEWER_ID, {});
      users.findVisibleAuthorIds.mockResolvedValue([AUTHOR_ID]);
      await service.search(VIEWER_ID, 'notes', 'hola', {});
      await service.explore(VIEWER_ID, {});
      expect(access.visibleWhere).toHaveBeenCalledTimes(4);
      for (const [args] of prisma.post.findMany.mock.calls) {
        expect(JSON.stringify(args.where)).toContain('"deletedAt":null');
      }
    });

    it('los guardados pasan por visibleWhere: una nota que ya no puede ver desaparece', async () => {
      await service.findManyByIdsForViewer(['note-1'], VIEWER_ID);
      expect(prisma.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ AND: [VISIBLE, expect.anything()] }),
        }),
      );
    });

    it('el conteo de notas es por viewer; el de publicaciones solo excluye la papelera', async () => {
      await service.countByAuthorIds([AUTHOR_ID], 'NOTE' as never, VIEWER_ID);
      await service.countByAuthorIds([AUTHOR_ID], 'MEDIA' as never, VIEWER_ID);
      const [note, media] = prisma.post.groupBy.mock.calls.map(([a]) => a.where);
      expect(note.AND).toEqual([VISIBLE]);
      expect(media.AND).toEqual([{ deletedAt: null }]);
      expect(access.visibleWhere).toHaveBeenCalledTimes(1);
    });

    it('crea una nota GROUP con su audiencia validada', async () => {
      prisma.post.create.mockResolvedValue(
        noteRow({ visibility: 'GROUP', audience: [{ userId: 'u1' }] }),
      );
      await service.createNote(AUTHOR_ID, {
        title: 'Privada',
        blocks: [{ type: 'PARAGRAPH', text: 'hola' }],
        visibility: 'GROUP' as never,
        audienceUserIds: ['u1', 'u1', 'u2'],
      });
      expect(access.assertAudience).toHaveBeenCalledWith(AUTHOR_ID, ['u1', 'u1', 'u2']);
      expect(prisma.post.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            visibility: 'GROUP',
            audience: { create: [{ userId: 'u1' }, { userId: 'u2' }] },
          }),
        }),
      );
    });

    it('rechaza audienceUserIds con una visibilidad que no es GROUP', async () => {
      await expect(
        service.createNote(AUTHOR_ID, {
          title: 'x',
          blocks: [{ type: 'PARAGRAPH', text: 'hola' }],
          visibility: 'PUBLIC' as never,
          audienceUserIds: ['u1'],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.post.create).not.toHaveBeenCalled();
    });

    it('editar: pasar de GROUP a PUBLIC limpia la audiencia', async () => {
      prisma.post.findUnique.mockResolvedValue(
        noteRow({ visibility: 'GROUP', audience: [{ userId: 'u1' }] }),
      );
      prisma.post.update.mockResolvedValue(noteRow());
      await service.updateNote('note-1', AUTHOR_ID, { visibility: 'PUBLIC' as never });
      expect(prisma.postAudience.deleteMany).toHaveBeenCalledWith({ where: { postId: 'note-1' } });
      expect(prisma.post.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.not.objectContaining({ audience: expect.anything() }),
        }),
      );
    });

    it('editar: pasar a GROUP exige audiencia; ya siendo GROUP se conserva si no se manda', async () => {
      prisma.post.findUnique.mockResolvedValue(noteRow());
      await expect(
        service.updateNote('note-1', AUTHOR_ID, { visibility: 'GROUP' as never }),
      ).rejects.toBeInstanceOf(BadRequestException);

      prisma.post.findUnique.mockResolvedValue(noteRow({ visibility: 'GROUP' }));
      prisma.post.update.mockResolvedValue(noteRow({ visibility: 'GROUP' }));
      await service.updateNote('note-1', AUTHOR_ID, { title: 'Nuevo título' });
      expect(prisma.postAudience.deleteMany).not.toHaveBeenCalled();
    });

    it('la audiencia solo se devuelve al autor de una nota GROUP', async () => {
      const row = noteRow({ visibility: 'GROUP' });
      prisma.post.findUnique.mockResolvedValue(row);
      prisma.postAudience.findMany.mockResolvedValue([{ postId: 'note-1', userId: 'u1' }]);
      users.getPublicViewsByIds.mockResolvedValue(
        new Map([
          [AUTHOR_ID, authorView],
          ['u1', { ...authorView, id: 'u1', username: 'u1' }],
        ]),
      );
      const own = await service.findOne('note-1', AUTHOR_ID);
      expect(own.visibility).toBe('GROUP');
      expect(own.audience?.map((u) => u.id)).toEqual(['u1']);

      prisma.postAudience.findMany.mockClear();
      const other = await service.findOne('note-1', VIEWER_ID);
      expect(other.audience).toBeUndefined();
      expect(prisma.postAudience.findMany).not.toHaveBeenCalled();
    });
  });

  describe('fileAssetId en imágenes de nota', () => {
    it('la portada y los bloques IMAGE devuelven fileAssetId', async () => {
      prisma.post.findUnique.mockResolvedValue(
        noteRow({
          coverFileAssetId: 'file-1',
          blocks: [
            {
              id: 'b1',
              postId: 'note-1',
              position: 0,
              type: 'IMAGE',
              text: null,
              fileAssetId: 'file-1',
              caption: 'pie',
            },
          ],
        }),
      );
      const note = await service.findOne('note-1', AUTHOR_ID);
      expect(note.cover?.fileAssetId).toBe('file-1');
      expect(note.blocks?.[0].image?.fileAssetId).toBe('file-1');
    });

    it('los medios de una publicación devuelven fileAssetId', async () => {
      prisma.post.findUnique.mockResolvedValue(postRow());
      const post = await service.findOne('post-1', AUTHOR_ID);
      expect(post.media?.[0].fileAssetId).toBe('file-1');
    });
  });

  describe('papelera', () => {
    it('restore: solo el autor, solo si está en la papelera', async () => {
      prisma.post.findUnique.mockResolvedValueOnce({ authorId: AUTHOR_ID, deletedAt: null });
      await expect(service.restore('post-1', AUTHOR_ID)).rejects.toBeInstanceOf(NotFoundException);
      prisma.post.findUnique.mockResolvedValueOnce({ authorId: 'otro', deletedAt: new Date() });
      await expect(service.restore('post-1', AUTHOR_ID)).rejects.toBeInstanceOf(ForbiddenException);
      prisma.post.findUnique.mockResolvedValueOnce({ authorId: AUTHOR_ID, deletedAt: new Date() });
      await service.restore('post-1', AUTHOR_ID);
      expect(prisma.post.update).toHaveBeenCalledWith({
        where: { id: 'post-1' },
        data: { deletedAt: null },
      });
    });

    it('purgeOwned borra la fila y los archivos sueltos huérfanos', async () => {
      prisma.post.findUnique.mockResolvedValue(postRow({ deletedAt: new Date() }));
      await service.purgeOwned('post-1', AUTHOR_ID);
      expect(prisma.post.delete).toHaveBeenCalledWith({ where: { id: 'post-1' } });
      expect(files.removeUnusedLoose).toHaveBeenCalledWith(['file-1'], AUTHOR_ID);
    });

    it('purgeOwned no toca algo que no está en la papelera', async () => {
      prisma.post.findUnique.mockResolvedValue(postRow());
      await expect(service.purgeOwned('post-1', AUTHOR_ID)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.post.delete).not.toHaveBeenCalled();
    });

    it('purgeExpired usa el corte, sigue si una falla y cuenta las borradas', async () => {
      const cutoff = new Date('2026-11-01T00:00:00Z');
      prisma.post.findMany.mockResolvedValue([
        postRow({ id: 'a', deletedAt: new Date('2026-10-01T00:00:00Z') }),
        postRow({ id: 'b', deletedAt: new Date('2026-10-02T00:00:00Z') }),
      ]);
      prisma.post.delete.mockRejectedValueOnce(new Error('boom'));
      const purged = await service.purgeExpired(cutoff);
      expect(purged).toBe(1);
      expect(prisma.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { deletedAt: { lt: cutoff } } }),
      );
    });
  });
});
