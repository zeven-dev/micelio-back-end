import { effectiveStatus, requiresApproval } from './account-status.util';

describe('account-status.util', () => {
  const now = new Date('2026-12-05T12:00:00Z');

  describe('effectiveStatus', () => {
    it('keeps a suspension that has not ended', () => {
      expect(
        effectiveStatus(
          { status: 'SUSPENDED', suspendedUntil: new Date('2026-12-06T00:00:00Z') },
          now,
        ),
      ).toBe('SUSPENDED');
    });

    it('treats an ended suspension as ACTIVE (no job needed)', () => {
      expect(effectiveStatus({ status: 'SUSPENDED', suspendedUntil: now }, now)).toBe('ACTIVE');
    });

    it('leaves ACTIVE and BANNED as they are', () => {
      expect(effectiveStatus({ status: 'ACTIVE', suspendedUntil: null }, now)).toBe('ACTIVE');
      expect(effectiveStatus({ status: 'BANNED', suspendedUntil: null }, now)).toBe('BANNED');
    });
  });

  it('requires approval only for TEACHER, DIRECTIVE and INSTITUTION', () => {
    expect(requiresApproval('TEACHER')).toBe(true);
    expect(requiresApproval('DIRECTIVE')).toBe(true);
    expect(requiresApproval('INSTITUTION')).toBe(true);
    expect(requiresApproval('STUDENT')).toBe(false);
    expect(requiresApproval('COLLECTIVE')).toBe(false);
    expect(requiresApproval('COMMUNITY')).toBe(false);
  });
});
