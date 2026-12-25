import { describe, expect, it } from 'vitest';
import { type HoleState, fillHole, specOf } from '../src/ui/holeDialog';

const M8: HoleState = { kind: 'tap', size: 'M8', fit: 1, d: '6,8', through: true, depth: '', length: '', head: '', headD: '', headH: '' };

describe('okno otworu', () => {
  it('wymiary z norm: wiertło, otwór pod śrubę i pogłębienie', () => {
    expect(fillHole({ ...M8, size: 'M10×1' }, 'size').d).toBe('9');
    expect(fillHole({ ...M8, kind: 'clear', fit: 2 }, 'fit').d).toBe('10');
    expect(fillHole({ ...M8, head: 'bore' }, 'head')).toMatchObject({ headD: '15', headH: '8,6' });
    expect(fillHole({ ...M8, head: 'sink' }, 'head')).toMatchObject({ headD: '17,9', headH: '' });
  });

  it('głębokość wiercenia idzie za gwintem i pogłębieniem', () => {
    const s = fillHole({ ...M8, through: false, length: '12' }, 'length');
    expect(s.depth).toBe('19');
    const bore = fillHole({ ...s, head: 'bore' }, 'head');
    expect(bore.depth).toBe('27,6');
    expect(fillHole({ ...bore, headH: '10' }, 'headH').depth).toBe('29');
    expect(fillHole({ ...bore, head: '' }, 'head').depth).toBe('19');
    expect(fillHole({ ...s, size: 'M10' }, 'size').depth).toBe('20');
    // Bez długości gwintu głębokość podaje użytkownik i nic jej nie zmienia.
    expect(fillHole({ ...M8, through: false, depth: '30', head: 'bore' }, 'head').depth).toBe('30');
  });

  it('gwint razem z pogłębieniem musi zmieścić się w otworze', () => {
    const s: HoleState = { ...M8, through: false, depth: '19', length: '12', head: 'bore', headD: '15', headH: '8,6' };
    expect(specOf(s)).toMatchObject({ at: 'length', wrong: expect.stringContaining('10,4') });
    expect(specOf({ ...s, depth: '20,6' })).toMatchObject({ depth: 20.6, thread: { length: null } });
    expect(specOf({ ...s, depth: '27,6' })).toMatchObject({ depth: 27.6, thread: { length: 12 } });
    expect(specOf({ ...s, head: '', depth: '12' })).toMatchObject({ depth: 12, thread: { length: null } });
  });
});
