# Cad-lite

Edytor CAD 2D w przeglądarce: rysowanie, warstwy, wymiary, kreskowanie, bloki, linia komend, DXF i wydruk PDF w skali.
Z rysunku powstają też dokładne bryły 3D, które można oglądać, składać i zapisać jako STEP lub STL.
TypeScript, własny renderer WebGL2, bez frameworka.

## Uruchomienie

```bash
npm install
npm run dev
```

`npm run build` tworzy jeden plik `dist/index.html`, który działa po dwukrotnym kliknięciu, bez serwera i instalacji.
Obok leży silnik brył (`occt.js` i `occt.wasm`, 23 MB, ok. 7 MB po kompresji). Wczytuje się przy pierwszej operacji 3D
i wymaga otwarcia programu ze strony internetowej, bo przeglądarka nie pozwala na to plikom z dysku.
`npm test` uruchamia testy.
Folder `pdf` to czytnik pdf.js (3 MB, na początek pobiera się ok. 0,6 MB po kompresji). Wczytuje się przy pierwszym pliku PDF, a sam plik nie opuszcza przeglądarki.

## Co działa

| Obszar | Zakres |
|---|---|
| Rysowanie | linia, polilinia z łukami, okrąg, łuk, prostokąt, wielokąt, elipsa, punkt, tekst |
| Zmiany | przesuń, kopiuj, obróć, skaluj, lustro, utnij, wydłuż, odsuń, zaokrąglij, fazuj, szyk, połącz, rozbij, usuń, uchwyty |
| Opis | wymiar liniowy, dopasowany, promienia, średnicy, kąta, skojarzone z obiektami i rzutami; kreskowanie z wyspami, skojarzone z obrysem; skala opisu |
| Struktura | warstwy (kolor, typ, grubość, widoczność, blokada, druk), bloki z edycją w miejscu, właściwości |
| Bryły 3D | widok 3D, wyciągnięcie i obrót obrysu, prostopadłościan, walec, kula, suma, różnica, część wspólna, zaokrąglenia i fazy krawędzi, przesuwanie w pionie i obrót w przestrzeni |
| Otwory i gwinty | otwór pod gwint, przelotowy pod śrubę albo zwykły, na wylot lub na głębokość, z pogłębieniem walcowym lub stożkowym; wymiary podpowiadane z ISO 2306, ISO 273 i DIN 974-1; wiercenie w modelu i na rzutach; gwint na wałku lub w gotowym otworze; cienkie linie według ISO 6410 na rzutach i przekrojach; opis `4× M8`, który sam liczy otwory; późniejsza zmiana wymiarów, przesuwanie i usuwanie; rozpoznawanie otworów w plikach STEP i w gotowych bryłach |
| Rzuty brył | komplet w układzie europejskim na nowym arkuszu, krawędzie niewidoczne, osie, izometria, przekroje z kreskowaniem i oznaczeniem A–A, wymiary w prawdziwym rozmiarze; rzuty zmieniają się razem z bryłą i same robią sobie miejsce, gdy urośnie bryła albo wykaz lub zmieni się format |
| Kieszenie i rowki | rowek pod wpust dobierany do średnicy wałka i ustawiany na jego osi (ISO 773), rowek w piaście dobierany do otworu, zwykły rowek, kieszeń prostokątna z promieniem naroży i kieszeń z dowolnego zamkniętego obrysu narysowanego w modelu albo na rzucie, także z wyspami; na głębokość albo na wylot; zmiana, przesuwanie, obrót, usuwanie, szyk, opis i tabela otworów działają tak jak przy otworach |
| Przekroje łamane | jedna linia cięcia przez otwory, które nie leżą w rzędzie: z uskokami w połowie drogi między wskazanymi punktami albo pod kątem, z obrotem pochylonej części do płaszczyzny rysunku; odcinki linii przesuwa się uchwytami |
| Linia cięcia za otworami | linia przekroju i kład idą za otworami, przez których środki przechodzą; gdy otwory się rozsuną, między nimi powstaje uskok, a gdy wrócą do rzędu, znika; w panelu można zostawić linię na stałe |
| Kłady | sam obrys cięcia z kreskowaniem, obok rzutu albo wprost na nim; cięcie samo ustawia się w poprzek wałka; kład na przedłużeniu linii cięcia łączy z rzutem oś, a odsunięty dostaje litery A–A; idzie za rzutem i za bryłą, a przeciągnięty wzdłuż wałka pokazuje przekrój w nowym miejscu |
| Nadlewy | materiał rosnący od ściany bryły na podaną wysokość, z dowolnego obrysu narysowanego w modelu albo na rzucie; także na wałku; otwory w nadlewie zostają przy zmianie wysokości i jadą razem z nim, a otwór pod nowym nadlewem przechodzi przez niego dalej; zmiana, przesuwanie, usuwanie, szyk i opis jak przy kieszeniach |
| Żebra | cienka ściana o prostym albo ukośnym grzbiecie, z dwóch punktów albo z narysowanych linii; końce same dochodzą do ściany albo do okrągłego nadlewu; w przekroju wzdłuż żebra nie ma kreskowania, tak jak każe norma; zmiana, przesuwanie, usuwanie, szyk i opis jak przy nadlewach |
| Pochylenia | kąt ścian w oknie nadlewu, kieszeni i żebra, do zmiany w każdej chwili; na gotowej bryle ściany wskazuje się w widoku 3D albo bierze wszystkie boczne naraz, a kąt liczy się od spodu bryły albo od wskazanej ściany; nadlewy, kieszenie i żebra zostają przy tym edytowalne |
| Skorupa | bryła wydrążona od środka do ścianek o podanej grubości, z otwartymi ścianami wskazanymi w widoku 3D; zaokrąglenia i fazy mogą być większe albo mniejsze od ścianki; otwory na wylot przechodzą przez ściankę, wokół otworów ślepych i kieszeni idzie ścianka, a nadlewy i żebra zostają pełne; grubość zmienia się w panelu także później, a słupki, żebra i otwory dodane po zrobieniu skorupy jadą za ścianką |
| Pokrywa | osobna bryła, która zamyka otwarcie skorupy: płyta z obrysem brzegu i rant wchodzący do środka z podanym luzem; rant omija słupki i żebra, które sięgają pod pokrywę; działa też na obudowie wczytanej ze STEP, po wskazaniu płaskiego brzegu w widoku 3D (`POKRYWA`) |
| Skręcanie pokrywy | słupki z gwintem M3–M6 w narożach skorupy albo równo po obwodzie okrągłego otwarcia, a w pokrywie otwory przelotowe pod łeb stożkowy, walcowy albo na wierzchu; rant przerywa się wokół słupków z tym samym luzem co przy ściance, a program podpowiada długość śruby (`SKRECANIE`) |
| Pokrywa za skorupą | pokrywa pamięta swoje wymiary, śruby i skorupę; po zmianie grubości ścianki dopasowują się rant, słupki, gwinty i otwory, a to, co dorobiono na płycie, zostaje; wymiary pokrywy zmienia się w panelu, a `POKRYWA` i `SKRECANIE` na gotowej parze zmieniają ją zamiast robić drugą |
| Śruby | bryły śrub z norm ISO 4762, ISO 10642 i ISO 4017, wstawione wszędzie tam, gdzie otwór przelotowy trafia w gwint innej bryły, także przez kilka płyt (`SRUBY`); długość dobiera się z typoszeregu, a w panelu można ją zmienić razem z łbem; śruby idą za zmianami pokrywy, na przekroju stoją całe i bez kreskowania, a wykaz części sam je liczy |
| Szyk otworów | rząd, siatka albo okrąg z jednego otworu, z podglądem na rysunku; ustawienia można później zmienić, a opisy, wymiary i tabela otworów idą za nimi; miejsca poza bryłą i zajęte są pomijane |
| Tabela otworów | numery przy otworach na rzucie, współrzędne od wskazanego punktu zerowego i opis; tabela zmienia się razem z bryłą, a numery zostają przy swoich otworach; zapis do CSV |
| Przekroje cząstkowe | falisty obrys, w którym widać wnętrze bryły, z kreskowaniem; płaszczyzna sama przechodzi przez otwór w obrysie i idzie za nim; kilka na jednym rzucie |
| Półprzekroje | po jednej stronie osi widok, po drugiej przekrój z kreskowaniem; granicą jest oś, która zostaje w środku bryły także po jej zmianie; wymiar połówkowy od krawędzi do osi pokazuje pełną średnicę z jedną strzałką |
| Widoki przerwane | środek długiego rzutu schowany między falistymi liniami albo zygzakiem, w poziomie i w pionie; wymiary nadal pokazują prawdziwą długość, a rzuty w osi i przekroje przerywają się razem |
| Arkusze | kartki A4–A0 z ramką i tabelką, rzuty w różnych skalach, warstwy osobno w każdym rzucie, rysowanie na papierze |
| Precyzja | przyciąganie do 9 rodzajów punktów, ortho, śledzenie biegunowe, siatka, współrzędne z klawiatury |
| Szczegóły | koło wycięte z rzutu albo przekroju i pokazane obok w większej skali, z kółkiem i literą na rzucie; wymiary pokazują prawdziwy rozmiar, a kółko idzie za powiększanym miejscem |
| Odnośniki | strzałka lub kropka, linia i półka z opisem; kilka strzałek do jednego opisu, numery pozycji w kółkach liczone po kolei; skojarzone z obiektami i rzutami |
| Tolerancje | pasowania ISO 286 do 500 mm z odchyłkami liczonymi z tabel normy (`H7`, `js6`, `H7/g6`), odchyłki `±0,1` i `+0,2 -0,1`, wymiary graniczne i pomocnicze; do DXF idą jako tolerancje wymiaru |
| Tolerancje geometryczne | ramki ISO 1101 z 14 rodzajami tolerancji, warunkami Ⓜ Ⓛ Ⓟ Ⓕ i kilkoma wierszami, wybierane w oknie z podglądem; strzałka pada prostopadle na krawędź i idzie za nią; bazy z kolejnymi literami, a zmiana litery poprawia ramki |
| Chropowatość | znaki ISO 1302 w trzech odmianach, z wartościami Ra i Rz i sposobem obróbki; stoją na krawędzi i idą za nią, a znak zbiorczy trzyma się miejsca nad tabelką |
| Wykaz części | tabela nad tabelką rysunkową zbiera numery z kółek; edycja jak w arkuszu kalkulacyjnym, wklejanie z Excela, zapis CSV; zmiana numeru działa w obie strony |
| Podkłady PDF | strona jako linie, łuki i teksty, do których działa przyciąganie, albo jako obraz (skany); skala z opisu na rysunku, z listy albo według znanego wymiaru; jeden obiekt na zablokowanej warstwie |
| Obrazy | podkład do obrysowania i logotyp na arkuszu: z pliku, przeciągnięte albo ze schowka (PNG, JPEG, WebP, GIF, SVG); skalowanie według znanego wymiaru, wyblaknięcie, przezroczystość; w PDF w pełnej jakości |
| Pliki | własny format `.cadlite` z numerem wersji, DXF z arkuszami, a z obrazami jako ZIP (zapis R2004, odczyt od R12 do R2018), PDF w skali, także wielostronicowy, STEP w obie strony, STL |

Pełna lista komend i skrótów jest w programie pod F1.

## Budowa

```
src/geometry      wektory, krzywe, przecięcia, odsunięcie, wykrywanie konturu
src/document      obiekty, warstwy, bloki, transakcje i undo, wymiary, czcionka kreskowa
src/interaction   komendy jako maszyny stanów, przyciąganie, wybór, uchwyty, kamera
src/commands      LINE, CIRCLE, MOVE, TRIM…
src/render        obiekty → odcinki i trójkąty, WebGL2, wzory linii i kreskowania
src/kernel        Open CASCADE w osobnym wątku: obrysy wchodzą, kształty wychodzą
src/io            format własny, DXF, PDF, STL
src/ui            płótno, panele, linia komend, okna
```

Zasady, których warto pilnować:

- `geometry` i `document` nie importują niczego z `render`, `interaction` ani `ui`. Dzięki temu rdzeń testuje się bez przeglądarki.
- Rysunek zmienia się wyłącznie przez `Transaction`. Rekordy są niezmienne, więc undo obejmuje też warstwy, bloki i ustawienia.
- Model i arkusze to osobne przestrzenie. `doc.entities`, `doc.search` i `doc.settings` dotyczą otwartej zakładki, więc komendy działają na obu bez zmian. Kod, który potrzebuje modelu, podaje `MODEL`.
- Komenda to generator: każde `yield` zadaje użytkownikowi pytanie. Nową komendę dopisuje się w `src/commands`.
- Ekran, podgląd, PDF i DXF korzystają z tych samych funkcji `display` i `dimShape`, więc pokazują to samo.
- Kreskowanie pamięta obiekty obrysu (`assoc`). `Transaction.commit` przelicza je w tej samej transakcji (`src/document/hatch.ts`), więc cofają się razem z obrysem. Kopie tworzy `copyEntities`, bo przepina powiązania.
- Wymiar pamięta obiekty, na których stoją jego punkty (`links`). W modelu przenosi go ta sama transakcja (`src/document/dimLinks.ts`). Na rzucie robi to `Drawing.followViews` poza historią cofania, bo linie rzutów też są poza nią.
- Odnośnik (`leader`) może wskazywać dowolne miejsce na krawędzi albo wnętrze pola, a nie tylko punkt charakterystyczny. Szuka go w zmienionym obiekcie `src/document/leaderLinks.ts`: najpierw przekształceniem całości, potem położeniem na tej samej krawędzi.
- Wykaz części (`parts`) aktualizuje transakcja (`refreshParts` w `src/document/parts.ts`), więc kółko i wiersz cofają się razem. Program nigdy sam nie kasuje wpisanych danych.
- Tabele pasowań (`src/document/fits.ts`) są przepisane z ISO 286-1, a nie liczone ze wzorów. Porównano je z czterema innymi zestawieniami, a różnice wyjaśniono szerokością pola. Pasowanie liczy się z wymiaru pokazanego na rysunku, żeby szum współrzędnych nie zmieniał przedziału.
- Znak chropowatości, ramka tolerancji i baza są odnośnikami (`leader`) o innym wyglądzie (`src/document/finish.ts`, `src/document/gtol.ts`), więc śledzenie krawędzi, kopiowanie i cofanie ma wspólne. Przy śledzeniu rzutów liczy się tylko położenie: silnik 3D oddaje krawędzie za każdym razem w innej kolejności.
- Szczegół (`detail` w rzucie, `src/document/detail.ts`) korzysta z linii policzonych dla rzutu i tylko je przycina (`src/geometry/disc.ts`). Po zmianie bryły szuka przesunięcia, przy którym najwięcej narożników z koła trafia na takie same narożniki.
- Otwór i gwint są cechą kształtu (`Shape.features`), a nie osobnym obiektem. Po każdej operacji silnik mierzy je na nowej bryle (`survey` w `src/kernel/holes.ts`): znajduje walec, głębokość, fazę przy wejściu i sprawdza, czy otwór nadal jest na wylot. Gwintu nie ma w geometrii; linie dorysowuje `src/kernel/threadLines.ts`, a zasłanianie liczy z siatki, którą rysunek już ma.
- Usunięcie otworu zdejmuje jego ściany i ślady na sąsiednich ścianach, więc bryła wraca dokładnie do poprzedniego kształtu (`unwrap` w `src/kernel/holes.ts`). Gdy brzeg otworu trafia w krawędź albo szew walca, powstaje korek przycięty do powierzchni bryły (`plug`). Zmiana i przesunięcie to zasypanie i ponowne wiercenie. Wynik jest sprawdzany, a w razie wątpliwości silnik odmawia i niczego nie zmienia.
- Kieszeń to ta sama cecha co otwór (`Feature.kind: 'pocket'`), tylko kształt opisuje pole `slot`: kierunek, długość i promień naroży (`src/document/pocket.ts`). Frezowanie i zasypywanie robi `src/kernel/pockets.ts`: kieszeń zamkniętą w jednej ścianie zdejmuje jak otwór, a otwartą z boku zasypuje korkiem ograniczonym sąsiednimi ścianami bryły (`wedge`). Wymiary wpustów są w `src/document/keys.ts`. Kieszeń z obrysu ma w `slot.loops` obrys i wyspy w swoim własnym układzie, z prawdziwymi łukami i elipsami, więc przesunięcie, obrót, odbicie i skala bryły niczego nie przeliczają na nowo (`src/commands/pocketShape.ts`).
- Nadlew (`Feature.kind: 'boss'`, `src/kernel/bosses.ts`) ma ten sam opis kształtu co kieszeń z obrysu, tylko rośnie w kierunku `dir`. Zmiana to zdjęcie i postawienie od nowa: najpierw zasypuje się otwory, które do niego należą, a na końcu wierci je w nowym miejscu. Nadlew postawiony na gotowym materiale ma znacznik `merged`, bo potem nie wiadomo, co do kogo należy, i silnik nie odcina go na siłę.
- Żebro (`src/kernel/ribs.ts`) to nadlew z polem `slot.rib`: wysokości na obu końcach, które końce dochodzą do ściany i jak głęboko w nią wchodzą. Przy usuwaniu dzieli się je sąsiednimi ścianami na kawałki i wycina tylko te, których boki widać z zewnątrz. `roundedUp` w `ops.ts` składa potem okręgi, które silnik zostawia pocięte na łuki.
- Pochylenie nadlewu, kieszeni i żebra to `slot.draft` w radianach. Obrys jest pełny na podstawie albo na wejściu, a w odległości t od niej węższy o `t·tan(draft)` (`shapeAt` w `src/document/pocket.ts`).
- `src/kernel/tilts.ts` pochyla ściany gotowej bryły. Żebra zdejmuje przedtem i stawia od nowa, bo ściany się od nich odsuwają. Ściana ma ten sam numer w siatce i w dokładnym kształcie (`src/document/faces.ts`), więc widok 3D i silnik mówią o tej samej.
- Stożek przedłuża się zawsze z tej samej powierzchni (`funnel` w `holes.ts`). Scalanie ścian w Open CASCADE myli się, gdy dwie części jednego stożka mają inny początek parametrów.
- Osie otworów i walców zasłoniętych za płaszczyzną przekroju są osobno (`Projection.behind`) i rysują się tylko razem z liniami niewidocznymi. O tym, co widać, decyduje siatka bryły (`coverOf`). Po zmianie obliczeń rzutu rośnie `DRAWN` w `src/io/native.ts` i zapisane rzuty przeliczają się po otwarciu pliku.
- Skorupę liczy `src/kernel/shells.ts`. Wnętrze powstaje z bryły bez otworów, kieszeni, nadlewów i żeber, a dopiero potem jest wycinane z prawdziwej. Zaokrąglenia mniejsze od ścianki wypełnia się przedtem do ostrych krawędzi, bo we wnętrzu i tak nie ma po nich śladu. Są trzy metody: odsunięcie ścian przez silnik, część wspólna odsuniętych ścian (bryły wypukłe) i ostre wnętrze zaokrąglone na nowo promieniem mniejszym o grubość ścianki. Każdy wynik musi być wszędzie oddalony od zewnętrznych ścian o grubość ścianki, inaczej program próbuje następnej metody albo odmawia.
- Gdy zaokrąglenie dna jest większe niż krawędzi pionowych, naroże jest swobodną łatą i po odsunięciu o grubość ścianki potrafi zawinąć się samo na siebie. Silnik uważa taką bryłę za poprawną, ale każde następne cięcie w tym miejscu się gubi. `Shells.folded` wykrywa to po odwróconych normalnych, a wnętrze powstaje wtedy z ostrych krawędzi zaokrąglonych od nowa promieniami mniejszymi o grubość ścianki.
- Skorupa pamięta wycięte wnętrze (`Shape.hollow`). Przy zmianie grubości wnętrze wraca do bryły i jest wycinane od nowa. Otwory przebijające ściankę są przedtem zasypywane, a na końcu wiercone w tych samych granicach: do połowy pustki przed i za ścianą, przez którą przechodziły. Słupek równy z brzegiem kończy się z nim także po zmianie grubości, a niższy zachowuje wysokość.
- Pokrywę liczy `src/kernel/lids.ts`. Obrys rantu bierze się z miejsca, w którym rant się kończy, bo tam widać pochylone ścianki i słupki. Odsuwa go `offsetPath` z `src/geometry`, a nie silnik: silnik dolicza położenie okręgu dwa razy, a po odsunięciu elipsy oddaje krzywe, których nie umie potem ciąć. Elipsy zamieniają się przedtem w łuki z dokładnością do jednej stutysięcznej wielkości obrysu.
- Skręcanie liczy `src/kernel/bolts.ts` na parze brył. O miejscu słupków decyduje obrys otwarcia przy brzegu, bo tam wchodzi śruba. Słupek wtapia się w obie ścianki, a to, co przy zaokrąglonym dnie wyszłoby na zewnątrz, obcina część wspólna z pełną bryłą, czyli skorupą i wnętrzem, które pamięta. Gdy po złączeniu zostają krawędzie krótsze od dwóch dziesięciotysięcznych wielkości bryły, łączenie powtarza się z większą tolerancją.
- Pokrywa trzyma w `Shape.cover` wymiary, środek brzegu, pole jego obrysu i sam rant, a w `SolidEnt.covers` numer skorupy. Zadanie `refit` (`src/kernel/refits.ts`) liczy skorupę i jej pokrywy razem, w układzie skorupy, więc odsunięcie pokrywy na bok niczego nie zmienia: zdejmuje śruby, zmienia grubość, wymienia rant i skręca od nowa. Płyta zostaje ta sama, dopóki nie zmieni się jej grubość albo obrys brzegu. Gdy czegoś nie da się dopasować do nowej grubości, najpierw zostają na miejscu śruby, a dopiero potem cała pokrywa.
- Śruba to zwykła bryła z oznaczeniem `Shape.screw` i gwintem zapisanym jako czop, a `SolidEnt.fastens` mówi, w której części siedzi jej łeb. Miejsca znajduje `src/document/joints.ts`, kształt robi `src/kernel/screws.ts`. Na przekroju wzdłuż osi śruba nie jest cięta, a od pozostałych brył odejmuje się ją przed cięciem, więc kreskowanie samo się na niej kończy; gwint otworu rysuje się dopiero poniżej jej końca. Wiersze śrub w wykazie pamięta `PartsEnt.screws`; wpisane w nie dane i usunięcie wiersza są zachowywane.
- Po zasypaniu kieszeni szew walca potrafi pobiec po jej dawnym śladzie, a na takiej ścianie silnik po cichu niczego nie wycina. `uncrooked` w `src/kernel/ops.ts` wykrywa krzywy szew i prostuje go: rozcina bryłę z dala od szwu, czyści połówki i składa je z powrotem.
- Rozpoznawanie (`recognize` w `src/kernel/holes.ts`) szuka pełnych walców wewnętrznych, łączy je na wspólnej osi i patrzy, co jest za ich końcami: dno, zwężenie czy wolna przestrzeń. Walce zapisane w STEP jako powierzchnie B-spline poznaje po normalnych (`roundOf`). Części powtórzone w złożeniu wczytuje raz i wstawia w wielu położeniach.
- Otwór ma numer (`Feature.id`), a rzut pamięta, z jakich otworów powstał (`Projection.holes`). Wymiary i opisy trafiają więc za swoim otworem bez zgadywania po położeniu (`src/document/holeMoves.ts`).
- Opis otworu to odnośnik z polem `hole`. Tekst liczy `src/document/holeNotes.ts` przy każdej zmianie bryły, a ręczna poprawka wyłącza przeliczanie.
- Widoczność krawędzi z silnika sprawdza jeszcze siatka bryły (`src/kernel/ghosts.ts`), bo przy otworze w ścianie walca silnik potrafi pokazać wylot z drugiej strony. Po zmianie sposobu liczenia rzutów trzeba podnieść `DRAWN` w `src/io/native.ts`, żeby stare pliki przeliczyły się po otwarciu.
- Przekrój cząstkowy (`ViewEnt.cutouts`, `src/document/cutout.ts`) składa się tak samo jak półprzekrój, tylko granicą jest zamknięta linia (`src/geometry/loopcut.ts`). Obrys i płaszczyznę dla obecnej bryły liczy `resolveCutouts`, więc wyrwanie idzie za otworem bez zmiany samego rzutu.
- Półprzekrój to zwykły rzut z polem `half`. Patrząc prostopadle, jedna połowa wygląda jak widok, a druga jak pełny przekrój, więc silnik liczy oba i składa je na osi (`src/document/half.ts`). Środek bryły wyznacza też silnik (`middle` w `src/kernel/ops.ts`) i oddaje go razem z liniami w `Projection.half`. Drugi koniec wymiaru połówkowego (`DimEnt.half`) liczy się z tej osi. W DXF taki wymiar sięga do krawędzi po drugiej stronie, a jego drugą połowę gasi styl (DIMSE2, DIMSD2).
- Przekrój łamany ma w `Section.path` wierzchołki linii cięcia (`src/document/steps.ts`). `stripsOf` zamienia je na pasy: dla każdego odcinka położenie bryły, w którym jego płaszczyzna leży na wspólnej płaszczyźnie rysunku, i zakres, który z niej widać. Silnik rzutuje bryłę w każdym położeniu, a `joinStrips` skleja pasy, więc reszta programu widzi zwykły przekrój. Otwory dostają te same przekształcenia (`Projections.features`), dzięki czemu wymiary i opisy trafiają na swoje miejsca.
- Linia cięcia nie pamięta swoich otworów. Gdy rzut macierzysty dostaje nowe linie, `followSection` w `src/document/cutFollow.ts` sprawdza, przez które środki przechodziła przed zmianą, i prowadzi ją przez ich nowe miejsca. Dzieje się to poza historią cofania, tak jak przy wymiarach. `Drawing` pamięta, przy jakim stanie rzutu obiekt stał, więc Ctrl+Z oddaje go co do bajta (`backTo`). Przekrój z przesuniętą linią czeka na nowe kreski, a dopiero potem idą za nim jego wymiary i szczegóły.
- Kład to przekrój z polem `profile` (`Section`, `src/document/profile.ts`). Silnik oddaje wtedy sam obrys ścian cięcia i brzegi okrągłych otworów, których oś leży w płaszczyźnie (`outline` w `src/kernel/ops.ts`). Obrót o 90° siedzi w osiach przekroju (`revolved`), więc na papierze nic się nie obraca, a kład przez skośny wałek działa tak samo. O tym, czy kład jest połączony osią, czy podpisany literami, decyduje samo jego położenie (`Projections.tie`); `refreshProfiles` prowadzi go za rzutem przed zatwierdzeniem transakcji.
- Szyk otworów jest zapisany przy otworze źródłowym (`Feature.pattern`), a kopie wiedzą, czyją są kopią i na którym miejscu (`Feature.copy`). Cechy wędrują z bryłą przez wszystkie operacje silnika, więc szyk nie potrzebuje osobnej pamięci; pilnują go `retie`, `untie` (`src/document/holePattern.ts`) i `joinFeatures`, gdy łączą się bryły.
- Tabela otworów (`src/document/holeTable.ts`) trzyma wiersze w obiekcie, bo numer raz nadany ma zostać przy otworze. Otwór poznaje się po numerze w bryle, a gdy ten się zmienił, po miejscu (`nameHoles`). Numery i znak punktu zerowego rysuje rzut, więc idą za jego skalą, miejscem i przerwaniami. Tabela idzie za bryłą poza historią, tak jak wymiary na rzutach.
- Widok przerwany to zwykły rzut z listą schowanych fragmentów (`ViewEnt.breaks`). Przejście między płaszczyzną rzutu a papierem daje `doc.views.map(e)` i tylko ono wie o przerwaniach (`src/document/breaks.ts`); kod, który wskazuje albo rysuje coś na rzucie, nie liczy tego sam. Wymiar pamięta schowaną część odcinka (`skip`), a linie rzutu przed ucięciem zostają w `ViewLines.whole`, więc przyciąganie i śledzenie trafiają w prawdziwe krawędzie.
- Rozsuwanie rzutów (`src/document/arrange.ts`) traktuje rzut z wymiarami i dopiskami jako całość, a rzuty w jednej osi jako jedną zmienną. Szuka układu o najmniejszym ruchu. Kolizje sprzed zmiany zostawia, bo ktoś mógł je ustawić celowo.
- `src/io/pdfRead.ts` wykonuje operatory strony, które podaje pdf.js, i zapisuje je jako obiekty: krzywe zamienia na łuki, cienkie pola na linie, przycięcia i desenie na gotową geometrię. Nie zna przeglądarki, więc testy uruchamiają go w Node. Czytnik działa w osobnym wątku, który można przerwać (`src/ui/pdfClient.ts`).
- Podkład jest zwykłym blokiem. Przyciąganie i wskazywanie w dużych blokach korzysta z indeksu (`src/document/blockIndex.ts`), więc 100 tysięcy linii nie spowalnia myszy.
- Obiektów z zablokowanej warstwy nie da się zaznaczyć na rysunku, ale nadal działa do nich przyciąganie.
- Dane obrazu (`Picture`) są wspólne dla kopii i zapisują się raz. `src/io/pictureFile.ts` usuwa z pliku metadane, w tym miejsce zrobienia zdjęcia, i przygotowuje obraz do PDF. Formaty inne niż PNG i JPEG przerabia przeglądarka (`src/ui/pictures.ts`).
- Kopia robocza większa niż pamięć `localStorage` przechodzi do IndexedDB (`src/ui/draft.ts`).
- Edycja bloku (`src/document/blockEdit.ts`) jest częścią stanu rysunku, więc cofanie przechodzi przez jej początek i koniec.
- Bryła (`solid`) trzyma dokładny kształt, gotową siatkę i macierz położenia. Wyświetlanie, przesuwanie, cofanie i zapis nie potrzebują silnika. Kopie dzielą jeden kształt.
- Rzut bryły (`view`) mówi tylko, co i skąd widać. Linie liczy silnik, a `Projections` trzyma je pod kluczem z kształtów i położeń, poza historią cofania. `ViewUpdater` przelicza brakujące na otwartym arkuszu oraz przed zapisem i wydrukiem.
- Komenda czeka na silnik przez `yield { kind: 'wait' }`. Esc porzuca wynik, a błąd silnika zostawia rysunek bez zmian.
- `scripts/occt.ts` podmienia w loaderze silnika dwa miejsca, które składały kod w locie. Gdy nowa wersja pakietu nie pasuje, budowanie się zatrzymuje.
- Zmiana struktury pliku podnosi `VERSION` w `src/io/native.ts` i dodaje migrację.

## Kontrola DXF niezależnym programem

```bash
pip install ezdxf pymupdf pillow
mkdir -p out && CADLITE_OUT=out npm test
python scripts/check_dxf.py out/kontrola.dxf out/podglad.png
python scripts/check_dxf.py out/kontrola.dxf out/arkusz.png Kontrola
```

`scripts/make_fixtures.py` tworzy w `ezdxf` pliki, na których testy sprawdzają import. `scripts/make_pictures.py` robi to samo dla obrazów w Pillow.

## Ograniczenia

- Brak DWG, więzów, xref i skryptów.
- W 3D nie ma jeszcze rysowania na dowolnej ścianie ani historii operacji: promienia gotowego zaokrąglenia nie da się zmienić, trzeba cofnąć i zrobić nowe.
- Zaokrąglenie ma stały promień, a faza jest równa z obu stron krawędzi. Krawędzie brył w bloku zmienia się w edycji bloku. W rzucie modelu bryła jest obrysem widzianym z góry; rzuty z ukrytymi liniami daje komenda RZUTY.
- Otwory z pliku STEP program rozpoznaje przy wczytaniu, a w gotowych bryłach (np. po odjęciu walca) po komendzie `ROZPOZNAJOTWORY`. Otwór to pełny okrągły walec otwarty z przynajmniej jednej strony: otwory wielokątne, podłużne i wychodzące za krawędź nim nie są. Gwintów w pliku STEP zwykle nie ma, więc otwór pod gwint wraca jako zwykły, a rozmiar gwintu trzeba potwierdzić w oknie.
- Bryła uszkodzona w pliku STEP wczytuje się jako siatka: widać ją, ale nie da się jej rzutować ani zmieniać.
- Zmiana i przesunięcie otworu usuwają fazę albo zaokrąglenie zrobione osobno na jego krawędzi. Otworu, którego ściana przechodzi w stożek, torus albo dowolną krzywą powierzchnię, czasem nie da się usunąć; program wtedy odmawia. Gwintu na wałku nie przesuwa się osobno.
- Gwinty są tylko metryczne, od M2 do M36, prawe. Nie widać ich w izometrii ani w widoku 3D, a do STEP idzie sam walec. Głębokość otworu liczy się od powierzchni, a długość gwintu pod pogłębieniem walcowym od jego dna.
- Półprzekrój robi się ze zwykłego rzutu, nie z izometrii, przekroju ani szczegółu, i nie dostaje oznaczenia A–A. Wskazana oś albo płaszczyzna stoi w miejscu, gdy bryła się zmienia; za bryłą idzie tylko środek.
- Przekrój cząstkowy też robi się tylko ze zwykłego rzutu. Zmiana kierunku patrzenia rzutu go usuwa, a kształt gotowej granicy można tylko przesunąć albo narysować od nowa.
- Kieszenie mają płaskie dno. Pochylonych ścian nie mają wycięcia na wylot, rowki pod wpust i kształty z elipsą. Kieszeń z obrysu powstaje raz: późniejsza zmiana narysowanej linii jej nie zmienia, trzeba w oknie wskazać nowy obrys (w szyku dopiero po jego rozłączeniu). Wymiary idą za nowym obrysem, gdy ma tyle samo boków co stary. Wpusty są pryzmatyczne, dla średnic 6–130 mm, bez tolerancji. Program nie rozpoznaje kieszeni w plikach STEP. Rowka, który przechodzi przez uskok albo łuk na brzegu bryły, czasem nie da się usunąć ani zmienić; program wtedy odmawia. Rowek w piaście idzie za średnicą i miejscem otworu, ale zachowuje swoją szerokość i głębokość; gdy przestają pasować do normy, program o tym mówi.
- Przekrój łamany liczy bryłę tyle razy, ile linia ma odcinków tnących, więc przy dużych bryłach trwa odpowiednio dłużej. Na takim przekroju nie przesuwa się otworów, a pochylonej części nie da się pokazać bez obrotu.
- Kład robi się ze zwykłego rzutu i pokazuje jedną bryłę: tę, którą wskazano. Płaszczyzna cięcia stoi w miejscu, gdy bryła się zmienia. Rzut pod kładem nie jest przerywany, a kierunku patrzenia przy kładzie bez liter nic nie pokazuje. Gdy cięcie rozdziela bryłę na osobne kawałki, na przykład przez okno na wylot, norma każe użyć zwykłego przekroju; zmienia się to w panelu.
- Nadlew ma płaskie czoło. Na krzywej ścianie musi się na niej mieścić w całości. Nadlewu, który przy stawianiu wszedł w inny materiał, na przykład w żebro, czasem nie da się zdjąć; program wtedy odmawia. Program nie rozpoznaje nadlewów w plikach STEP.
- Żebro ma prosty grzbiet i stoi na jednej podstawie. Nie zakryje otworu, który jest na jego drodze, i nie da się go zdjąć, gdy jego krawędzie zaokrąglono; program wtedy odmawia. Bez kreskowania rysują się tylko żebra postawione komendą `ZEBRO`, nie te z wyciągniętego obrysu albo ze STEP.
- `POCHYL` działa na ścianach płaskich i walcowych prostopadłych do podstawy, o najwyżej 60°. Ściany stykające się z zaokrągloną krawędzią trzeba pochylić przed zaokrągleniem. Otwór, którego ściany pochylono, przestaje być otworem na liście i w tabeli.
- Skorupa ma jedną grubość na całej bryle i idzie do środka, wymiary zewnętrzne się nie zmieniają. Grubości nie da się już zmienić, gdy zaokrąglono albo sfazowano brzeg otwarcia, pochylono ściany bryły albo złożono ją z inną; zaokrąglenia wewnątrz trzeba po zmianie zrobić jeszcze raz. Na zaokrąglonym albo sfazowanym brzegu otwartej ściany ścianka jest cieńsza o to zaokrąglenie. Program odmawia, gdy w wąskim miejscu wnętrze by się zamknęło, i czasem przy narożu, w którym schodzą się różne promienie; wtedy lepiej zrobić skorupę przed zaokrągleniem.
- W narożach, w których większe zaokrąglenie dna spotyka mniejsze zaokrąglenie krawędzi pionowych, ścianka może być cieńsza o najwyżej 20%. Program podaje wtedy jej najmniejszą grubość.
- Sama z siebie pokrywa idzie tylko za zmianą grubości ścianki. Po innej zmianie skorupy, na przykład po zaokrągleniu krawędzi, trzeba wcisnąć „Dopasuj” w panelu pokrywy. Brzeg otwarcia musi być płaski i nieprzerwany. Pokrywy zrobione przed wersją 25 pliku nie pamiętają swoich wymiarów, więc nie idą za skorupą.
- Śruby idą same za zmianą grubości skorupy, wymiarów pokrywy i skręcenia. Po przesunięciu części albo zmianie otworu ręcznie trzeba wydać `SRUBY` jeszcze raz. Śruba, w której coś wycięto, staje się zwykłą bryłą. Nakrętek i podkładek program nie wstawia.
- Słupki, gwinty i otwory po skręceniu są zwykłymi elementami obu brył: zmienia się je i usuwa osobno. Słupek wtopiony w ścianki da się zdjąć albo zmienić tylko wtedy, gdy skorupa pamięta swoje wnętrze. W narożu z otworem albo innym słupkiem program odmawia skręcenia. Śruby poprawione ręcznie zostają przy zmianie grubości na swoich miejscach.
- Szyk otworów ma najwyżej 500 otworów i leży na jednej ścianie. Nie powiela gwintów na wałkach ani innych elementów bryły, a do STEP idą same otwory.
- Tabela otworów jest jedna na rzut i obejmuje otwory widoczne od czoła; bocznych i skośnych w niej nie ma. Numery na rzucie ustawia program i nie da się ich przesunąć ręcznie. W DXF tabela jest blokiem z linii i tekstów, a po ponownym wczytaniu nie zmienia się już z bryłą.
- Przerwanie ma zawsze kierunek poziomy albo pionowy i nie da się go zrobić na izometrii ani na szczególe. Do DXF widok przerwany idzie jako linie, a wymiar przez przerwanie jako gotowy tekst, więc w innym programie nie przeliczy się sam.
- Linia cięcia zostaje na miejscu, gdy nie da się jej poprowadzić przez wszystkie otwory, na przykład gdy dwa staną naprzeciw siebie; program wtedy o tym mówi. Nowy uskok omija sąsiednie otwory, o ile ma gdzie stanąć; uskoki ustawione wcześniej ustępują tylko otworom z linii. Kład nie dostaje uskoków. Osie półprzekrojów nadal stoją w miejscu.
- Szczegół ma zawsze kształt koła i nie da się go wyciąć z innego szczegółu ani z rzutu modelu 2D.
- Rozsuwanie nie zmienia samo skali: gdy brakuje miejsca, mówi o tym, a mniejszą skalę dobiera komenda `ROZSUN`. Nie przestawia też rzutów na inną stronę ani na drugi arkusz.
- Rzuty brył nie pokazują linii przenikania brył, których nie połączono.
- Przekrój tnie całą bryłę jedną płaszczyzną: nie ma przekrojów stopniowych, półprzekrojów ani wyrwań. Kreskuje wszystkie przecięte części, także śruby. Przekroju nie poprowadzi się przez inny przekrój ani przez izometrię. Siatki z DXF są w nich pomijane.
- Gdy bryła mocno urośnie, rzuty mogą na siebie zajść: program nie rozsuwa ich ani nie zmienia skali sam.
- W DXF rzuty brył są zwykłymi liniami i łukami.
- Do DXF bryły trafiają jako siatki. Dokładny kształt zachowują STEP i `.cadlite`. Siatki z DXF można oglądać i przesuwać, ale nie składać.
- STEP wczytuje kształty bez nazw i kolorów. Zapis sprawdzono odczytem w Open CASCADE, a nie w innych programach.
- Wstawienia bloków leżą na wysokości 0, także gdy w DXF są uniesione.
- Wymiary i wzory linii mają w każdym rzucie tę samą wielkość na papierze. DXF tego nie zapisze: w innych programach wymiary mają wielkość z modelu.
- Wymiary wstawia się w modelu albo na rzutach brył. Rzuty modelu są prostokątne i nieobrócone.
- DXF sprawdzono na 3191 publicznych plikach (LibreDWG, LibreCAD, QCAD, ezdxf i inne) i w `ezdxf`, a nie w samym AutoCAD-zie.
- DXF trzyma obrazy w osobnych plikach. Program zapisuje je razem jako ZIP, a przy otwieraniu samego DXF mówi, których brakuje. Nie czyta plików TIFF; pasuje za to ten sam obraz zapisany jako PNG albo JPEG. Przycięte obrazy wczytuje w całości.
- Obrazy leżą zawsze pod rysunkiem, a w widoku 3D widać tylko ich obrys. Na ekranie mają najwyżej 4096 pikseli, w pliku i PDF pełną rozdzielczość.
- Podkład PDF w postaci linii nie pokazuje cieniowań, masek przezroczystości ani tekstów w alfabetach, których nie ma czcionka programu. Okno wstawiania wypisuje, czego brakuje; wszystko pokazuje „Obraz strony”. Teksty mają krój programu z szerokością z PDF. Pola półprzezroczyste zostają obrysem, żeby nie zasłaniały planu. Plików z hasłem program nie otwiera.
- Zamianę PDF na linie sprawdzono na 1134 plikach testowych pdf.js i 131 rysunkach z publicznych DXF, porównując obraz z `pdftoppm`.
- Import pomija bryły ACIS (3DSOLID), regiony, maski (WIPEOUT) i obiekty nakładek. Program wypisuje, co pominął. Binarnego DXF nie czyta.
- Linie konstrukcyjne (XLINE, RAY) po wczytaniu mają długość rysunku, a multilinie i tabele są zwykłymi obiektami.
- Gdy wymiar w pliku ma inny zapis niż w programie (stopy i cale, nietypowe dopiski), zostaje tekst z pliku i nie zmienia się razem z geometrią.
- Odnośnik w DXF to LEADER z opisem MTEXT. Odnośniki z innych programów wczytują się jako odnośniki, gdy mają prostą linię i jeden opis; krzywoliniowe, łamane i z blokiem zamiast tekstu zostają liniami i tekstem. Położenie tekstu się nie zmienia.
- Pasowania poza ISO 286 (powyżej 500 mm, pola `za`, `zb`, `zc`) zapisują się jako samo oznaczenie, bez odchyłek.
- Program sprawdza zapis ramki tolerancji (wartość, Ø, potrzebę bazy), ale nie to, czy tolerancja ma sens dla tej części.
- Znak chropowatości, ramka tolerancji i baza są w DXF blokami z linii i tekstów, bo wiele programów pomija obiekt TOLERANCE. U nas wracają jako swoje obiekty, o ile nikt nie zmienił jego treści.
- Wykaz części w DXF jest blokiem z linii i tekstów. U nas wraca jako wykaz, o ile nikt nie zmienił jego treści w innym programie i nie ma więcej niż ok. 14 tysięcy znaków.
- Wykaz nie dzieli się na kilka arkuszy ani kolumn. Liczbę sztuk wpisuje się ręcznie.
- Wymiary i odnośniki wczytane z DXF nie są powiązane z obiektami; wiąże je komenda POWIAZ. Do DXF powiązania nie trafiają.
- Wymiar wiąże się z końcami, środkami, kwadrantami i okręgami, a nie z dowolnym punktem na linii ani z przecięciem dwóch obiektów. Gdy bryła zmieni się nie do poznania, wymiar na rzucie może trafić w inny punkt tego samego rodzaju.
- Splajny z DXF zamieniają się na polilinie.
- Kreskowanie podąża za obrysem po zakończeniu komendy, a nie w trakcie przeciągania. Kreskowania z DXF, które mają kilka rozłącznych pól albo omijają ramkę tekstu, wczytują się bez powiązania. Obrys z krzywych (elipsy, bloki rozciągnięte) jest przybliżony odcinkami.
- Rozciągnięty blok (różne skale X i Y) pokazuje się podczas edycji bez zniekształcenia. Punktu bazowego i nazwy bloku nie da się zmienić.
- Utnij i wydłuż nie działają na elipsach, a zaokrąglij i fazuj na łukach.
- Teksty interfejsu są po polsku w kodzie, bez osobnego pliku tłumaczeń.
- Kopia robocza w przeglądarce obejmuje rysunki do 30 tys. obiektów.

## Licencja

[MIT](LICENSE). Program korzysta z bibliotek `rbush` (MIT), `earcut` (ISC) i `quickselect` (ISC).
Silnik brył to Open CASCADE Technology w wydaniu `replicad-opencascadejs` (LGPL 2.1 z wyjątkiem Open CASCADE). Leży w osobnych plikach, które można podmienić; `occt-LICENSE.txt` zawiera jego licencję i opis zmian.
Czytnik PDF to pdf.js fundacji Mozilla (Apache 2.0), dołączony bez zmian; `pdf/LICENSE.txt` zawiera jego licencję oraz licencje dekoderów i czcionek.
Kształty liter: Hershey Simplex, A. V. Hershey, U.S. National Bureau of Standards.
