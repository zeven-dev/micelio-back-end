import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FoldersService } from './folders.service';

describe('FoldersService', () => {
  let foldersService: FoldersService;
  let events: { emit: jest.Mock };
  let prisma: {
    folder: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
      findUnique: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
      delete: jest.Mock;
    };
    fileAsset: { count: jest.Mock };
    $transaction: jest.Mock;
  };

  const root = { id: 'root', userId: 'user-1', name: 'Fotos', parentId: null, deletedAt: null };

  beforeEach(() => {
    prisma = {
      folder: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        delete: jest.fn(),
      },
      fileAsset: { count: jest.fn().mockResolvedValue(0) },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    events = { emit: jest.fn() };
    foldersService = new FoldersService(
      prisma as unknown as PrismaService,
      events as unknown as EventEmitter2,
    );
  });

  describe('findAllForUser', () => {
    it('lists root folders scoped to the requesting user', async () => {
      prisma.folder.findMany.mockResolvedValue([]);
      await foldersService.findAllForUser('user-1');
      expect(prisma.folder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'user-1', parentId: null, deletedAt: null } }),
      );
    });

    it('lists the direct children of a folder', async () => {
      prisma.folder.findUnique.mockResolvedValue(root);
      prisma.folder.findMany.mockResolvedValue([]);

      await foldersService.findAllForUser('user-1', 'root');

      expect(prisma.folder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'user-1', parentId: 'root', deletedAt: null } }),
      );
    });

    it('never lists the children of a folder owned by someone else', async () => {
      prisma.folder.findUnique.mockResolvedValue({ ...root, userId: 'other-user' });
      await expect(foldersService.findAllForUser('user-1', 'root')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(prisma.folder.findMany).not.toHaveBeenCalled();
    });
  });

  describe('findOneOrFail', () => {
    it('throws NotFoundException when the folder does not exist', async () => {
      prisma.folder.findUnique.mockResolvedValue(null);
      await expect(foldersService.findOneOrFail('missing', 'user-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('throws ForbiddenException when the folder belongs to another user', async () => {
      prisma.folder.findUnique.mockResolvedValue({ ...root, userId: 'other-user' });
      await expect(foldersService.findOneOrFail('root', 'user-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  describe('findOneWithPath', () => {
    it('returns the breadcrumb from the root down to the folder', async () => {
      const child = {
        id: 'child',
        userId: 'user-1',
        name: 'Bocetos',
        parentId: 'root',
        deletedAt: null,
      };
      prisma.folder.findUnique
        .mockResolvedValueOnce(child) // findOneOrFail
        .mockResolvedValueOnce({ _count: { files: 2, children: 0 } }) // _count
        .mockResolvedValueOnce({ id: 'root', name: 'Fotos', parentId: null }); // ancestro

      const result = await foldersService.findOneWithPath('child', 'user-1');

      expect(result.path).toEqual([
        { id: 'root', name: 'Fotos' },
        { id: 'child', name: 'Bocetos' },
      ]);
    });
  });

  describe('create', () => {
    it('throws ConflictException when a sibling already has that name', async () => {
      prisma.folder.findFirst.mockResolvedValue({ id: 'existing' });
      await expect(foldersService.create('user-1', { name: 'Fotos' })).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('creates a root folder when the name is free', async () => {
      prisma.folder.create.mockResolvedValue(root);

      const result = await foldersService.create('user-1', { name: 'Fotos' });

      expect(prisma.folder.create).toHaveBeenCalledWith({
        data: { name: 'Fotos', userId: 'user-1', parentId: null },
      });
      expect(result.name).toBe('Fotos');
    });

    it('creates a sub-folder under a parent the user owns', async () => {
      prisma.folder.findUnique.mockResolvedValue(root);
      prisma.folder.create.mockResolvedValue({ id: 'child', parentId: 'root' });

      await foldersService.create('user-1', { name: 'Bocetos', parentId: 'root' });

      expect(prisma.folder.create).toHaveBeenCalledWith({
        data: { name: 'Bocetos', userId: 'user-1', parentId: 'root' },
      });
    });

    it("rejects a sub-folder under another user's folder", async () => {
      prisma.folder.findUnique.mockResolvedValue({ ...root, userId: 'other-user' });
      await expect(
        foldersService.create('user-1', { name: 'Bocetos', parentId: 'root' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    // La unicidad se valida por hermanos, no globalmente: el mismo nombre en dos ramas es válido.
    it('allows the same name under a different parent', async () => {
      prisma.folder.findUnique.mockResolvedValue(root);
      prisma.folder.create.mockResolvedValue({ id: 'child' });

      await foldersService.create('user-1', { name: 'Fotos', parentId: 'root' });

      expect(prisma.folder.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ parentId: 'root', name: 'Fotos' }),
        }),
      );
      expect(prisma.folder.create).toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('renames without moving when parentId is absent', async () => {
      prisma.folder.findUnique.mockResolvedValue(root);
      prisma.folder.update.mockResolvedValue({ ...root, name: 'Obra' });

      await foldersService.update('root', 'user-1', { name: 'Obra' });

      expect(prisma.folder.update).toHaveBeenCalledWith({
        where: { id: 'root' },
        data: { name: 'Obra', parentId: null },
      });
    });

    it('throws ConflictException when renaming onto a sibling name', async () => {
      prisma.folder.findUnique.mockResolvedValue(root);
      prisma.folder.findFirst.mockResolvedValue({ id: 'other' });

      await expect(
        foldersService.update('root', 'user-1', { name: 'Obra' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.folder.update).not.toHaveBeenCalled();
    });

    it('moves a folder to the root when parentId is null', async () => {
      const child = {
        id: 'child',
        userId: 'user-1',
        name: 'Bocetos',
        parentId: 'root',
        deletedAt: null,
      };
      prisma.folder.findUnique.mockResolvedValue(child);
      prisma.folder.update.mockResolvedValue({ ...child, parentId: null });

      await foldersService.update('child', 'user-1', { parentId: null });

      expect(prisma.folder.update).toHaveBeenCalledWith({
        where: { id: 'child' },
        data: { name: 'Bocetos', parentId: null },
      });
    });

    it('rejects making a folder its own parent', async () => {
      prisma.folder.findUnique.mockResolvedValue(root);
      await expect(
        foldersService.update('root', 'user-1', { parentId: 'root' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    // El ciclo es el riesgo real de las sub-carpetas: mover una carpeta dentro de su propia
    // descendencia deja un subárbol que ninguna consulta puede recorrer.
    it('rejects moving a folder into its own descendant', async () => {
      const grandChild = {
        id: 'grandchild',
        userId: 'user-1',
        name: 'Tinta',
        parentId: 'child',
        deletedAt: null,
      };
      prisma.folder.findUnique
        .mockResolvedValueOnce(root) // findOneOrFail de la carpeta movida
        .mockResolvedValueOnce(grandChild) // findOneOrFail del nuevo padre
        .mockResolvedValueOnce({ parentId: 'root' }); // ancestro: 'child' cuelga de 'root'

      await expect(
        foldersService.update('root', 'user-1', { parentId: 'grandchild' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.folder.update).not.toHaveBeenCalled();
    });
  });
  // Fase 2: la cascada de carpeta → archivos se detiene si alguno está en una publicación
  // (`post_media` referencia con `Restrict`); Postgres aborta el borrado completo.
  describe('remove (papelera)', () => {
    it('manda la carpeta y su subárbol a la papelera con un soft delete', async () => {
      prisma.folder.findUnique.mockResolvedValue(root);
      prisma.folder.findMany.mockResolvedValueOnce([{ id: 'child' }]).mockResolvedValueOnce([]);

      await foldersService.remove('root', 'user-1');

      expect(prisma.folder.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['root', 'child'] }, deletedAt: null },
        data: { deletedAt: expect.any(Date) },
      });
      expect(prisma.folder.delete).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('responde 409 si algún archivo del subárbol lo usa una publicación o nota', async () => {
      prisma.folder.findUnique.mockResolvedValue(root);
      prisma.fileAsset.count.mockResolvedValue(2);

      await expect(foldersService.remove('root', 'user-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.folder.updateMany).not.toHaveBeenCalled();
    });

    it('una carpeta que ya está en la papelera no se puede borrar de nuevo (404)', async () => {
      prisma.folder.findUnique.mockResolvedValue({ ...root, deletedAt: new Date() });
      await expect(foldersService.remove('root', 'user-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('restore', () => {
    const stamp = new Date('2026-12-01T00:00:00Z');
    const trashed = { ...root, deletedAt: stamp };

    it('restaura solo lo que cayó en el mismo borrado', async () => {
      prisma.folder.findUnique.mockResolvedValue(trashed);
      prisma.folder.findMany
        .mockResolvedValueOnce([{ id: 'child' }]) // collectSubtreeIds nivel 1
        .mockResolvedValueOnce([]) // nivel 2
        .mockResolvedValueOnce([{ id: 'root' }, { id: 'child' }]); // mismo deletedAt

      await foldersService.restore('root', 'user-1');

      expect(prisma.folder.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['root', 'child'] } },
        data: { deletedAt: null },
      });
    });

    it('agrega " (restaurada)" si el nombre ya lo ocupa una carpeta viva', async () => {
      prisma.folder.findUnique.mockResolvedValue(trashed);
      prisma.folder.findMany.mockResolvedValue([]);
      prisma.folder.findFirst.mockResolvedValueOnce({ id: 'otra' }).mockResolvedValueOnce(null);

      await foldersService.restore('root', 'user-1');

      expect(prisma.folder.update).toHaveBeenCalledWith({
        where: { id: 'root' },
        data: { name: 'Fotos (restaurada)', parentId: null },
      });
    });

    it('si la carpeta madre sigue en la papelera, vuelve a la raíz', async () => {
      prisma.folder.findUnique
        .mockResolvedValueOnce({ ...trashed, parentId: 'padre' })
        .mockResolvedValueOnce({ deletedAt: stamp });
      prisma.folder.findMany.mockResolvedValue([]);

      await foldersService.restore('root', 'user-1');

      expect(prisma.folder.update).toHaveBeenCalledWith({
        where: { id: 'root' },
        data: { name: 'Fotos', parentId: null },
      });
    });

    it('404 si no está en la papelera y 403 si es de otra persona', async () => {
      prisma.folder.findUnique.mockResolvedValueOnce(root);
      await expect(foldersService.restore('root', 'user-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      prisma.folder.findUnique.mockResolvedValueOnce({ ...trashed, userId: 'otra' });
      await expect(foldersService.restore('root', 'user-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  describe('purga', () => {
    const trashed = { ...root, deletedAt: new Date('2026-10-01T00:00:00Z') };

    it('purgeOwned borra la fila y emite folder.deleted con el subárbol', async () => {
      prisma.folder.findUnique.mockResolvedValue(trashed);
      prisma.folder.findMany.mockResolvedValueOnce([{ id: 'child' }]).mockResolvedValueOnce([]);

      await foldersService.purgeOwned('root', 'user-1');

      expect(prisma.folder.delete).toHaveBeenCalledWith({ where: { id: 'root' } });
      expect(events.emit).toHaveBeenCalledWith('folder.deleted', {
        userId: 'user-1',
        folderIds: ['root', 'child'],
      });
    });

    it('un archivo usado por una publicación frena la purga con 409 y sin evento', async () => {
      prisma.folder.findUnique.mockResolvedValue(trashed);
      prisma.folder.delete.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('FK', { code: 'P2003', clientVersion: '5' }),
      );
      await expect(foldersService.purgeOwned('root', 'user-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('purgeExpired sigue con las demás aunque una falle y cuenta las borradas', async () => {
      prisma.folder.findMany
        .mockResolvedValueOnce([
          { id: 'a', userId: 'user-1' },
          { id: 'b', userId: 'user-1' },
        ])
        .mockResolvedValue([]);
      prisma.folder.findUnique.mockResolvedValue({ id: 'x' });
      prisma.folder.delete.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({});

      const purged = await foldersService.purgeExpired(new Date());

      expect(purged).toBe(1);
      expect(prisma.folder.delete).toHaveBeenCalledTimes(2);
    });
  });
});
