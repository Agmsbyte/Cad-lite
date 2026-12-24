import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Picture } from '../src/document/types';
import { fromBase64, toBase64 } from '../src/io/base64';
import { decodePng, inflated, pdfPicture, pictureInfo, withoutMetadata } from '../src/io/pictureFile';
import { baseName } from '../src/document/pictures';
import { unzip, zip } from '../src/io/zip';

const files = JSON.parse(readFileSync(new URL('fixtures/pictures.json', import.meta.url), 'utf8')) as {
  png: { name: string; file: string; w: number; h: number; rgb: string; alpha: string }[];
  przeplot: string; png16: string; jpeg: Record<string, string>;
};
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const has = (b: Uint8Array, s: string) => Buffer.from(b).includes(s);
const jpeg = (name: string) => fromBase64(files.jpeg[name]!);

describe('pliki obrazów', () => {
  it.each(files.png)('PNG „$name” ma te same piksele co w Pillow', async ({ file, w, h, rgb, alpha }) => {
    const b = fromBase64(file);
    expect(pictureInfo(b)).toMatchObject({ mime: 'image/png', w, h, plain: true });
    const px = await decodePng(b);
    expect([px.w, px.h, hex(px.rgb), hex(px.alpha)]).toEqual([w, h, rgb, alpha]);
  });

  it('PNG z przeplotem i 16-bitowy wymagają przerobienia, bo PDF ich nie przyjmie', () => {
    expect(pictureInfo(fromBase64(files.przeplot))?.plain).toBe(false);
    expect(pictureInfo(fromBase64(files.png16))?.plain).toBe(false);
  });

  it('JPEG: zwykły i szary przechodzą, CMYK i obrócony przez aparat trzeba przerobić', () => {
    expect(pictureInfo(jpeg('zwykły'))).toEqual({ mime: 'image/jpeg', w: 16, h: 8, channels: 3, plain: true });
    expect(pictureInfo(jpeg('szary'))).toMatchObject({ channels: 1, plain: true });
    expect(pictureInfo(jpeg('cmyk'))).toMatchObject({ channels: 4, plain: false });
    expect(pictureInfo(jpeg('z telefonu'))).toMatchObject({ w: 16, h: 8, plain: false });
  });

  it('coś, co nie jest obrazem, i ucięty plik dają null, a nie wyjątek', () => {
    expect(pictureInfo(new TextEncoder().encode('to nie obraz'))).toBeNull();
    for (const b of [jpeg('z telefonu'), fromBase64(files.png[0]!.file)]) for (let n = 0; n < 40; n++) expect(() => pictureInfo(b.slice(0, n))).not.toThrow();
  });

  it('metadane znikają, a obraz zostaje bez zmian', async () => {
    const photo = jpeg('z telefonu');
    expect(has(photo, 'TajnyAparat') && has(photo, 'prywatna notatka')).toBe(true);
    const clean = withoutMetadata(photo);
    for (const s of ['Exif', 'TajnyAparat', 'prywatna notatka']) expect(has(clean, s)).toBe(false);
    // To samo zdjęcie zapisane od razu bez metadanych jest identyczne.
    expect(hex(clean)).toBe(hex(jpeg('zwykły')));
    const { file, rgb } = files.png[0]!;
    const png = withoutMetadata(fromBase64(file));
    expect(has(fromBase64(file), 'prywatna notatka') && !has(png, 'prywatna notatka')).toBe(true);
    expect(hex((await decodePng(png)).rgb)).toBe(rgb);
  });

  it('do PDF JPEG idzie bez przepakowania, a przezroczysty PNG dostaje maskę', async () => {
    const pic = (name: string, mime: Picture['mime'], data: string | null): Picture => ({ name, mime, data, w: 1, h: 1 });
    const photo = (await pdfPicture(pic('a.jpg', 'image/jpeg', files.jpeg['zwykły']!)))!;
    expect(photo.dict).toContain('/DCTDecode');
    expect(photo.dict).toContain('/Width 16 /Height 8');
    expect(hex(photo.body)).toBe(hex(jpeg('zwykły')));
    const { file, rgb, alpha } = files.png[1]!;
    const png = (await pdfPicture(pic('a.png', 'image/png', file)))!;
    expect(hex(await inflated(png.body))).toBe(rgb);
    expect(hex(await inflated(png.mask!.body))).toBe(alpha);
    expect((await pdfPicture(pic('b.png', 'image/png', files.png[0]!.file)))!.mask).toBeUndefined();
    expect(await pdfPicture(pic('brak.png', 'image/png', null))).toBeNull();
  });

  it('base64 działa w obie strony także dla dużych danych', () => {
    const b = Uint8Array.from({ length: 200_001 }, (_, i) => (i * 31) & 255);
    expect(hex(fromBase64(toBase64(b)))).toBe(hex(b));
  });
});

describe('archiwum ZIP', () => {
  it('zapisane pliki wracają z polskimi nazwami i tą samą zawartością', async () => {
    const list = [{ name: 'żółw.dxf', data: new TextEncoder().encode('treść') }, { name: 'obraz.png', data: fromBase64(files.png[0]!.file) }];
    // Znacznik UTF-8 w nagłówku: bez niego Windows pokazuje krzaki zamiast polskich liter.
    expect(zip(list)[7]! & 8).toBe(8);
    expect((await unzip(zip(list))).map((e) => [e.name, hex(e.data)])).toEqual(list.map((e) => [e.name, hex(e.data)]));
  });

  it('czyta archiwum z kompresją i folderami, zrobione w innym programie', async () => {
    // python: zipfile, ZIP_DEFLATED; folder rysunki/, plik rysunki/a.txt = "ala " * 50, __MACOSX/a.txt
    const b = fromBase64(ZIP_DEFLATED);
    const list = await unzip(b);
    expect(list.map((e) => e.name)).toEqual(['rysunki/a.txt']);
    expect(new TextDecoder().decode(list[0]!.data)).toBe('ala '.repeat(50));
    expect(baseName(list[0]!.name)).toBe('a.txt');
    expect(baseName('C:\\Projekty\\Dom\\plan.png')).toBe('plan.png');
  });

  it('odrzuca coś, co nie jest archiwum', async () => {
    await expect(unzip(new Uint8Array(100))).rejects.toThrow('ZIP');
  });
});

const ZIP_DEFLATED = 'UEsDBBQAAAAAAAAAIQAAAAAAAAAAAAAAAAAIAAAAcnlzdW5raS9QSwMEFAAAAAgAEnmYXf8SLEQJAAAAyAAAAA0AAAByeXN1bmtpL2EudHh0S8xJVEgcBhgAUEsDBBQAAAAIABJ5mF2DFtyMAwAAAAEAAAAOAAAAX19NQUNPU1gvYS50eHSrAABQSwECFAMUAAAAAAAAACEAAAAAAAAAAAAAAAAACAAAAAAAAAAAAAAAgAEAAAAAcnlzdW5raS9QSwECFAMUAAAACAASeZhd/xIsRAkAAADIAAAADQAAAAAAAAAAAAAAgAEmAAAAcnlzdW5raS9hLnR4dFBLAQIUAxQAAAAIABJ5mF2DFtyMAwAAAAEAAAAOAAAAAAAAAAAAAACAAVoAAABfX01BQ09TWC9hLnR4dFBLBQYAAAAAAwADAK0AAACJAAAAAAA=';
