import { describe, expect, it } from 'vitest';
import { type HoleState, fillHole, specOf, stateOf } from '../src/ui/holeDialog';

const M8: HoleState = { kind: 'tap', size: 'M8', fit: 1, d: '6,8', through: true, depth: '', flat: false, length: '', head: '', headD: '', headH: '' };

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

  it('okno zmiany zaczyna od wymiarów otworu i oddaje je bez zmian', () => {
    const list = [
      { d: 6.8, depth: 23, thread: { name: 'M8', d: 8, core: 6.8, length: 16 } }, { d: 9, depth: null }, { d: 9, depth: null, head: { kind: 'bore', d: 15, depth: 8.6 } } as const,
      { d: 7.3, depth: 12.5, flat: true as const }, { d: 9, depth: 20, head: { kind: 'sink', d: 17.9, depth: 4.45 } } as const,
    ];
    for (const spec of list) expect(specOf(stateOf(spec))).toEqual({ ...spec, ...('head' in spec && spec.head && { head: { ...spec.head, depth: expect.closeTo(spec.head.depth, 9) } }) });
    // Zwykły otwór o średnicy wiertła pod gwint: po przełączeniu na gwintowany jest od razu właściwy rozmiar.
    const drilled = stateOf({ d: 6.8, depth: 14 });
    expect(drilled).toMatchObject({ kind: 'plain', size: 'M8' }); expect(stateOf({ d: 10.2, depth: null })).toMatchObject({ kind: 'plain', size: 'M12' });
    expect(stateOf(list[0]!)).toMatchObject({ kind: 'tap', size: 'M8', length: '16' });
    // Średnica z tabeli otworów pod śruby wraca jako otwór pod śrubę, a inna jako zwykła.
    expect(stateOf(list[1]!)).toMatchObject({ kind: 'clear', size: 'M8', fit: 1 }); expect(stateOf(list[3]!)).toMatchObject({ kind: 'plain', d: '7,3' });
  });
});
