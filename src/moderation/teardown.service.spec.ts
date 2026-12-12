import { TeardownService } from './teardown.service';

describe('TeardownService', () => {
  const NOW = new Date('2027-01-20T00:00:00Z');
  let accounts: Record<string, jest.Mock>;
  let storage: { deleteByPrefix: jest.Mock };
  let admin: { recordAction: jest.Mock };
  let service: TeardownService;

  beforeEach(() => {
    accounts = {
      listDueTeardowns: jest.fn().mockResolvedValue(['u1', 'u2']),
      getTeardownState: jest.fn().mockResolvedValue({
        status: 'BANNED',
        teardownAt: new Date('2027-01-10T00:00:00Z'),
        teardownDoneAt: null,
      }),
      teardown: jest.fn().mockResolvedValue(undefined),
    };
    storage = { deleteByPrefix: jest.fn().mockResolvedValue(3) };
    admin = { recordAction: jest.fn().mockResolvedValue(undefined) };
    service = new TeardownService(
      accounts as never,
      admin as never,
      { get: jest.fn() } as never,
      storage as never,
    );
  });

  it('desmonta las bajas vencidas: S3, base y auditoría', async () => {
    await expect(service.runDue(NOW)).resolves.toBe(2);
    expect(storage.deleteByPrefix).toHaveBeenCalledWith('users/u1/');
    expect(accounts.teardown).toHaveBeenCalledWith('u2');
    expect(admin.recordAction).toHaveBeenCalledTimes(2);
  });

  it('una baja revertida entre la lista y el desmonte no se toca', async () => {
    accounts.getTeardownState.mockResolvedValue({
      status: 'ACTIVE',
      teardownAt: null,
      teardownDoneAt: null,
    });
    await expect(service.runDue(NOW)).resolves.toBe(0);
    expect(storage.deleteByPrefix).not.toHaveBeenCalled();
    expect(accounts.teardown).not.toHaveBeenCalled();
  });

  it('si S3 falla la cuenta queda pendiente y las demás siguen', async () => {
    storage.deleteByPrefix.mockRejectedValueOnce(new Error('s3'));
    await expect(service.runDue(NOW)).resolves.toBe(1);
    expect(accounts.teardown).toHaveBeenCalledTimes(1);
    expect(accounts.teardown).toHaveBeenCalledWith('u2');
  });
});
