import { describe, expect, it } from 'vitest';
import { hubLap } from '../src/document/keys';
import { START, type PocketState, planOf, specFrom, stateOf, toKind } from '../src/ui/pocketDialog';

const s = (patch: Partial<PocketState>): PocketState => ({ ...START, ...patch });
describe('okno kieszeni', () => {
  it('wpust bez wybranego rozmiaru dobiera się do wałka', () => {
    expect(planOf(s({ kind: 'key', size: '', length: '40' }))).toEqual({ kind: 'key', b: null, t: null, length: 40 });
    expect(planOf(s({ kind: 'key', size: '8', d: '8', depth: '4', length: '32' }))).toEqual({ kind: 'key', b: 8, t: 4, length: 32 });
    expect(planOf(s({ kind: 'hub', size: '' }))).toEqual({ kind: 'hub', b: null, t: null }); expect(planOf(s({ kind: 'hub', size: '8', d: '8', depth: '3,3' }))).toEqual({ kind: 'hub', b: 8, t: 3.3 });
  });
  it('rowek i kieszeń', () => {
    expect(planOf(s({ kind: 'slot', d: '8', length: '30', depth: '5', through: false }))).toEqual({ kind: 'free', spec: { d: 8, depth: 5, slot: { length: 30, r: 4 } } });
    expect(planOf(s({ kind: 'rect', d: '20', length: '40', r: '2,5', through: true }))).toEqual({ kind: 'free', spec: { d: 20, depth: null, slot: { length: 40, r: 2.5 } } });
  });
  it('kieszeń nie zaczyna od promienia, który robi z niej rowek', () => {
    const got = planOf(toKind(START, 'rect')); expect(got).toMatchObject({ kind: 'free' }); expect(got).toMatchObject({ spec: { d: 8, slot: { length: 40, r: 2 } } });
    expect(toKind(s({ kind: 'slot', d: '20', r: '3' }), 'rect')).toMatchObject({ r: '3' }); expect(toKind(s({ kind: 'key', size: '10', d: '10', depth: '5' }), 'hub')).toMatchObject({ kind: 'hub', d: '10', depth: '3,3' });
  });
  it('mówi, co poprawić', () => {
    expect(planOf(s({ kind: 'slot', d: '8', length: '6', depth: '5' }))).toMatchObject({ at: 'length', wrong: expect.stringContaining('dłuższy') });
    expect(planOf(s({ kind: 'rect', d: '20', length: '40', r: '11', depth: '5' }))).toMatchObject({ at: 'r' }); expect(planOf(s({ kind: 'slot', d: '', length: '30' }))).toMatchObject({ at: 'd' });
    expect(planOf(s({ kind: 'slot', d: '8', length: '30', depth: '0', through: false }))).toMatchObject({ at: 'depth' }); expect(planOf(s({ kind: 'key', size: '', length: '-1' }))).toMatchObject({ at: 'length' });
  });
  it('zmiana gotowego rowka zachowuje jego rodzaj', () => {
    const key = { d: 8, depth: 4, slot: { length: 40, r: 4, use: 'key' as const } }; expect(specFrom({ ...stateOf(key), length: '50' }, key)).toEqual({ d: 8, depth: 4, slot: { length: 50, r: 4, use: 'key' } });
    const hub = { d: 8, depth: null, slot: { length: 3.3 + hubLap(15, 8), r: 0, use: 'hub' as const, bore: 15 } }; expect(stateOf(hub)).toMatchObject({ kind: 'hub', d: '8', depth: '3,3' });
    expect(specFrom({ ...stateOf(hub), depth: '4' }, hub)).toEqual({ d: 8, depth: null, slot: { length: 4 + hubLap(15, 8), r: 0, use: 'hub', bore: 15 } });
    const rect = { d: 20, depth: null, slot: { length: 40, r: 3 } }; expect(stateOf(rect)).toMatchObject({ kind: 'rect', through: true, r: '3' }); expect(stateOf({ d: 8, depth: 5, slot: { length: 30, r: 4 } })).toMatchObject({ kind: 'slot' });
  });
});
