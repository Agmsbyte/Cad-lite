import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { fullDrawing } from './drawing';
import { boxShape, cylinderShape } from './shapes';
import { shift3 } from '../src/geometry/mat3d';
import { writeDxf } from '../src/io/dxfWrite';
import { fitScale, layoutPage, sheetPage, writePdf } from '../src/io/plot';
import { boxCenter } from '../src/geometry/bbox';

/** Z CADLITE_OUT=katalog zapisuje pliki do ręcznej kontroli innym programem (scripts/check_dxf.py). */
const out = process.env['CADLITE_OUT'];
it.runIf(out)('zapisuje pliki do kontroli', async () => {
  const d = fullDrawing();
  // Bryły jako siatki: ich budowę też sprawdza niezależny program.
  d.transact('bryły', (tx) => tx.addMany([{ type: 'solid', shape: boxShape(30, 20, 10), m: shift3(300, 0, 5) }, { type: 'solid', shape: cylinderShape(8, 25), m: shift3(300, 50, 0) }]));
  mkdirSync(out!, { recursive: true });
  writeFileSync(`${out}/kontrola.dxf`, writeDxf(d));
  const page = { paper: 'A3', landscape: true, frame: true } as const;
  const o = { ...page, scale: fitScale(d, page), center: boxCenter(d.extents()!), mono: false, title: 'Kołnierz', author: 'Test', date: '2026-01-01' };
  writeFileSync(`${out}/kontrola.pdf`, await writePdf([layoutPage(d, o)], 'Kołnierz'));
  writeFileSync(`${out}/arkusz.pdf`, await writePdf(d.layoutList.map((l) => sheetPage(d, l)), 'Kołnierz'));
  expect(o.scale).toBeGreaterThan(0);
});
