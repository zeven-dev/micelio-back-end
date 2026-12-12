import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SocialService } from '../social/social.service';
import { UsersService } from '../users/users.service';
import { PostAccessRef, PostAccessService } from './post-access.service';

const AUTHOR = 'author-1';
const VIEWER = 'viewer-1';

function ref(overrides: Partial<PostAccessRef> = {}): PostAccessRef {
  return { id: 'note-1', authorId: AUTHOR, visibility: 'PUBLIC', deletedAt: null, ...overrides };
}

describe('PostAccessService', () => {
  let service: PostAccessService;
  let prisma: { postAudience: { findUnique: jest.Mock } };
  let users: { filterActiveUserIds: jest.Mock };
  let social: { areMutual: jest.Mock; getMutualIds: jest.Mock };

  beforeEach(() => {
    prisma = { postAudience: { findUnique: jest.fn().mockResolvedValue(null) } };
    users = { filterActiveUserIds: jest.fn(async (ids: string[]) => new Set(ids)) };
    social = {
      areMutual: jest.fn().mockResolvedValue(false),
      getMutualIds: jest.fn().mockResolvedValue([]),
    };
    service = new PostAccessService(
      prisma as unknown as PrismaService,
      users as unknown as UsersService,
      social as unknown as SocialService,
    );
  });

  describe('canViewPost', () => {
    it('lo borrado no lo ve nadie, ni su autor, por las rutas normales', async () => {
      const post = ref({ deletedAt: new Date() });
      expect(await service.canViewPost(post, AUTHOR)).toBe(false);
      expect(await service.canViewPost(post, VIEWER)).toBe(false);
    });

    it('el autor siempre ve lo suyo, sea cual sea la visibilidad', async () => {
      for (const visibility of ['PUBLIC', 'FOLLOWERS', 'GROUP'] as const) {
        expect(await service.canViewPost(ref({ visibility }), AUTHOR)).toBe(true);
      }
    });

    it('PUBLIC: cualquiera, incluso sin sesión', async () => {
      expect(await service.canViewPost(ref(), VIEWER)).toBe(true);
      expect(await service.canViewPost(ref(), undefined)).toBe(true);
    });

    it('FOLLOWERS: solo con follow mutuo; sin sesión no', async () => {
      const post = ref({ visibility: 'FOLLOWERS' });
      expect(await service.canViewPost(post, VIEWER)).toBe(false);
      social.areMutual.mockResolvedValue(true);
      expect(await service.canViewPost(post, VIEWER)).toBe(true);
      expect(social.areMutual).toHaveBeenCalledWith(AUTHOR, VIEWER);
      expect(await service.canViewPost(post, undefined)).toBe(false);
    });

    it('GROUP: solo quien está en la audiencia; sin sesión no', async () => {
      const post = ref({ visibility: 'GROUP' });
      expect(await service.canViewPost(post, VIEWER)).toBe(false);
      prisma.postAudience.findUnique.mockResolvedValue({ postId: 'note-1' });
      expect(await service.canViewPost(post, VIEWER)).toBe(true);
      expect(prisma.postAudience.findUnique).toHaveBeenCalledWith({
        where: { postId_userId: { postId: 'note-1', userId: VIEWER } },
        select: { postId: true },
      });
      expect(await service.canViewPost(post, undefined)).toBe(false);
    });
  });

  describe('visibleWhere', () => {
    it('sin sesión: solo lo público y no borrado', async () => {
      expect(await service.visibleWhere(undefined)).toEqual({
        deletedAt: null,
        author: { status: { not: 'CLOSED' } },
        OR: [{ visibility: 'PUBLIC' }],
      });
      expect(social.getMutualIds).not.toHaveBeenCalled();
    });

    it('con sesión: público, propio, mutuos y audiencias donde está', async () => {
      social.getMutualIds.mockResolvedValue(['m1', 'm2']);
      expect(await service.visibleWhere(VIEWER)).toEqual({
        deletedAt: null,
        author: { status: { not: 'CLOSED' } },
        OR: [
          { visibility: 'PUBLIC' },
          { authorId: VIEWER },
          { visibility: 'FOLLOWERS', authorId: { in: ['m1', 'm2'] } },
          { visibility: 'GROUP', audience: { some: { userId: VIEWER } } },
        ],
      });
    });
  });

  describe('assertAudience', () => {
    beforeEach(() => social.getMutualIds.mockResolvedValue(['u1', 'u2']));

    it('acepta mutuos activos y quita repetidos', async () => {
      expect(await service.assertAudience(AUTHOR, ['u1', 'u1', 'u2'])).toEqual(['u1', 'u2']);
    });

    it('rechaza vacía, al propio autor, a quien no es mutuo y a cuentas que no están en pie', async () => {
      await expect(service.assertAudience(AUTHOR, [])).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.assertAudience(AUTHOR, [AUTHOR, 'u1'])).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(service.assertAudience(AUTHOR, ['u1', 'desconocido'])).rejects.toBeInstanceOf(
        BadRequestException,
      );
      users.filterActiveUserIds.mockResolvedValue(new Set(['u1']));
      await expect(service.assertAudience(AUTHOR, ['u1', 'u2'])).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rechaza más de 50 personas', async () => {
      const many = Array.from({ length: 51 }, (_, i) => `u${i}`);
      await expect(service.assertAudience(AUTHOR, many)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });
});
