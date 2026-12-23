# Cad-lite

Edytor CAD 2D w przeglądarce: rysowanie, warstwy, wymiary, kreskowanie, bloki, linia komend, DXF i wydruk PDF w skali.
TypeScript, własny renderer WebGL2, bez frameworka.

## Uruchomienie

```bash
npm install
npm run dev
```

`npm run build` tworzy jeden plik `dist/index.html`, który działa po dwukrotnym kliknięciu, bez serwera i instalacji.
`npm test` uruchamia testy.

## Co działa

| Obszar | Zakres |
|---|---|
| Rysowanie | linia, polilinia z łukami, okrąg, łuk, prostokąt, wielokąt, elipsa, punkt, tekst |
| Zmiany | przesuń, kopiuj, obróć, skaluj, lustro, utnij, wydłuż, odsuń, zaokrąglij, fazuj, szyk, połącz, rozbij, usuń, uchwyty |
| Opis | wymiar liniowy, dopasowany, promienia, średnicy, kąta; kreskowanie z wyspami, skojarzone z obrysem; skala opisu |
| Struktura | warstwy (kolor, typ, grubość, widoczność, blokada, druk), bloki z edycją w miejscu, właściwości |
| Arkusze | kartki A4–A0 z ramką i tabelką, rzuty w różnych skalach, warstwy osobno w każdym rzucie, rysowanie na papierze |
| Precyzja | przyciąganie do 9 rodzajów punktów, ortho, śledzenie biegunowe, siatka, współrzędne z klawiatury |
| Pliki | własny format `.cadlite` z numerem wersji, DXF z arkuszami (zapis R2004, odczyt od R12 do R2018), PDF w skali, także wielostronicowy |

Pełna lista komend i skrótów jest w programie pod F1.

## Budowa

```
src/geometry      wektory, krzywe, przecięcia, odsunięcie, wykrywanie konturu
src/document      obiekty, warstwy, bloki, transakcje i undo, wymiary, czcionka kreskowa
src/interaction   komendy jako maszyny stanów, przyciąganie, wybór, uchwyty, kamera
src/commands      LINE, CIRCLE, MOVE, TRIM…
src/render        obiekty → odcinki i trójkąty, WebGL2, wzory linii i kreskowania
src/io            format własny, DXF, PDF
src/ui            płótno, panele, linia komend, okna
```

Zasady, których warto pilnować:

- `geometry` i `document` nie importują niczego z `render`, `interaction` ani `ui`. Dzięki temu rdzeń testuje się bez przeglądarki.
- Rysunek zmienia się wyłącznie przez `Transaction`. Rekordy są niezmienne, więc undo obejmuje też warstwy, bloki i ustawienia.
- Model i arkusze to osobne przestrzenie. `doc.entities`, `doc.search` i `doc.settings` dotyczą otwartej zakładki, więc komendy działają na obu bez zmian. Kod, który potrzebuje modelu, podaje `MODEL`.
- Komenda to generator: każde `yield` zadaje użytkownikowi pytanie. Nową komendę dopisuje się w `src/commands`.
- Ekran, podgląd, PDF i DXF korzystają z tych samych funkcji `display` i `dimShape`, więc pokazują to samo.
- Kreskowanie pamięta obiekty obrysu (`assoc`). `Transaction.commit` przelicza je w tej samej transakcji (`src/document/hatch.ts`), więc cofają się razem z obrysem. Kopie tworzy `copyEntities`, bo przepina powiązania.
- Edycja bloku (`src/document/blockEdit.ts`) jest częścią stanu rysunku, więc cofanie przechodzi przez jej początek i koniec.
- Zmiana struktury pliku podnosi `VERSION` w `src/io/native.ts` i dodaje migrację.

## Kontrola DXF niezależnym programem

```bash
pip install ezdxf pymupdf pillow
mkdir -p out && CADLITE_OUT=out npm test
python scripts/check_dxf.py out/kontrola.dxf out/podglad.png
python scripts/check_dxf.py out/kontrola.dxf out/arkusz.png Kontrola
```

`scripts/make_fixtures.py` tworzy w `ezdxf` pliki, na których testy sprawdzają import.

## Ograniczenia

- Brak DWG, 3D, więzów, xref i skryptów.
- Wymiary i wzory linii mają w każdym rzucie tę samą wielkość na papierze. DXF tego nie zapisze: w innych programach wymiary mają wielkość z modelu.
- Wymiary wstawia się w modelu, nie na arkuszu. Rzuty są prostokątne i nieobrócone.
- DXF sprawdzono na 3191 publicznych plikach (LibreDWG, LibreCAD, QCAD, ezdxf i inne) i w `ezdxf`, a nie w samym AutoCAD-zie.
- Import pomija obrazy, bryły 3D, regiony, maski (WIPEOUT), tolerancje geometryczne i obiekty nakładek. Program wypisuje, co pominął. Binarnego DXF nie czyta.
- Linie konstrukcyjne (XLINE, RAY) po wczytaniu mają długość rysunku, a multilinie, tabele i odnośniki są zwykłymi obiektami.
- Gdy wymiar w pliku ma inny zapis niż w programie (stopy i cale, tolerancje), zostaje tekst z pliku i nie zmienia się razem z geometrią.
- Splajny z DXF zamieniają się na polilinie.
- Kreskowanie podąża za obrysem po zakończeniu komendy, a nie w trakcie przeciągania. Kreskowania z DXF, które mają kilka rozłącznych pól albo omijają ramkę tekstu, wczytują się bez powiązania. Obrys z krzywych (elipsy, bloki rozciągnięte) jest przybliżony odcinkami.
- Rozciągnięty blok (różne skale X i Y) pokazuje się podczas edycji bez zniekształcenia. Punktu bazowego i nazwy bloku nie da się zmienić.
- Utnij i wydłuż nie działają na elipsach, a zaokrąglij i fazuj na łukach.
- Teksty interfejsu są po polsku w kodzie, bez osobnego pliku tłumaczeń.
- Kopia robocza w przeglądarce obejmuje rysunki do 30 tys. obiektów.

## Licencja

[MIT](LICENSE). Program korzysta z bibliotek `rbush` (MIT), `earcut` (ISC) i `quickselect` (ISC).
Kształty liter: Hershey Simplex, A. V. Hershey, U.S. National Bureau of Standards.
