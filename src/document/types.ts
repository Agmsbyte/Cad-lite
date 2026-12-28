import type { Curve, Path } from '../geometry/curves';
import type { Mat3D, Vec3 } from '../geometry/mat3d';
import type { Vec } from '../geometry/vec';
import type { Loop } from '../kernel/protocol';
import type { Frame, LookName } from './looks';

/** Trwały identyfikator obiektu, niezależny od miejsca w pamięci. */
export type EntityId = number;

/** null = „jak warstwa”; 'fg' = czarny na jasnym tle, biały na ciemnym (kolor 7 w DXF). */
export type Color = string;

interface Common {
  readonly id: EntityId;
  readonly layer: string;
  readonly color: Color | null;
  readonly linetype: string | null;
  /** Mnożnik długości kresek tego obiektu; brak = 1. */
  readonly ltScale?: number;
  /** Grubość w milimetrach na papierze. */
  readonly weight: number | null;
}

export interface LineEnt extends Common { readonly type: 'line'; readonly a: Vec; readonly b: Vec }
export interface PolylineEnt extends Common, Path { readonly type: 'polyline' }
export interface CircleEnt extends Common { readonly type: 'circle'; readonly c: Vec; readonly r: number }
/** Łuk zawsze od a0 do a1 przeciwnie do ruchu wskazówek. */
export interface ArcEnt extends Common { readonly type: 'arc'; readonly c: Vec; readonly r: number; readonly a0: number; readonly a1: number }
export interface EllipseEnt extends Common {
  readonly type: 'ellipse'; readonly c: Vec;
  /** Wektor od środka do końca dłuższej półosi. */
  readonly major: Vec; readonly ratio: number;
  readonly t0: number; readonly t1: number;
}
export interface PointEnt extends Common { readonly type: 'point'; readonly p: Vec }
export type HAlign = 'left' | 'center' | 'right';
export type VAlign = 'base' | 'middle' | 'top';
export interface TextEnt extends Common {
  readonly type: 'text'; readonly p: Vec; readonly text: string;
  readonly h: number; readonly rot: number; readonly ha: HAlign; readonly va: VAlign;
  /** Szerokość liter względem zwykłej; brak = 1. */
  readonly width?: number;
}

/** Rodzina równoległych linii: kąt, punkt bazowy, przesunięcie i odstęp kolejnych linii, kreski. */
export interface HatchLine { readonly angle: number; readonly x: number; readonly y: number; readonly dx: number; readonly dy: number; readonly dashes: readonly number[] }
export interface HatchEnt extends Common {
  readonly type: 'hatch'; readonly loops: readonly Path[];
  readonly pattern: string; readonly scale: number; readonly angle: number;
  /** Definicja wzoru spoza biblioteki programu, np. z wczytanego DXF. */
  readonly lines?: readonly HatchLine[];
  /** Obiekty, z których powstał obrys. Po ich zmianie kreskowanie liczy się od nowa. */
  readonly assoc?: readonly EntityId[];
}
export type DimKind = 'linear' | 'aligned' | 'radius' | 'diameter' | 'angular';
/**
 * linear/aligned: a, b = punkty mierzone, at = położenie linii wymiarowej, angle = kierunek pomiaru (linear).
 * radius/diameter: a = środek, b = punkt na okręgu, at = położenie tekstu.
 * angular: c = wierzchołek, a, b = punkty na ramionach, at = punkt na łuku wymiarowym.
 */
export interface DimEnt extends Common {
  readonly type: 'dim'; readonly kind: DimKind;
  readonly a: Vec; readonly b: Vec; readonly at: Vec;
  readonly c?: Vec; readonly angle?: number;
  /** Tekst zamiast zmierzonej wartości; <> wstawia pomiar. */
  readonly text?: string;
  /** Wielkość tekstu i strzałek względem ustawień rysunku; brak = 1. */
  readonly size?: number;
  /** Mnożnik mierzonej długości, np. 0,5 dla szczegółu narysowanego dwa razy większego. */
  readonly factor?: number;
  /** Wymiar połówkowy: od krawędzi a do osi b, ale z pełną wartością i jedną strzałką. */
  readonly half?: true;
  /** Schowana część odcinka od a do b na widoku przerwanym (mm papieru); wymiar liczy się razem z nią. */
  readonly skip?: Vec;
  /** Obiekty, z którymi wędrują punkty wymiaru. */
  readonly links?: DimLinks;
  readonly tol?: DimTol;
}
/** Tolerancja: pole ISO 286 (dev = z odchyłkami), odchyłka w obie strony, górna i dolna albo wymiary graniczne. Liczby w jednostkach rysunku, kąty w stopniach. */
export type DimTol =
  | { readonly t: 'fit'; readonly code: string; readonly dev?: true }
  | { readonly t: 'sym'; readonly v: number }
  | { readonly t: 'dev' | 'lim'; readonly up: number; readonly low: number };
export type DimLinks = Readonly<Partial<Record<'a' | 'b' | 'c', EntityId>>>;
export interface InsertEnt extends Common {
  readonly type: 'insert'; readonly block: string; readonly p: Vec;
  readonly sx: number; readonly sy: number; readonly rot: number;
}

/**
 * Rzut: okno na arkuszu, przez które widać model. Współrzędne p, w, h są w milimetrach papieru,
 * center w jednostkach modelu. Zawartość rysuje się osobno, bo ma własną skalę i warstwy.
 */
export interface ViewportEnt extends Common {
  readonly type: 'viewport'; readonly p: Vec; readonly w: number; readonly h: number;
  readonly center: Vec;
  /** Mianownik skali: 50 = 1:50, 0,5 = 2:1. */
  readonly scale: number;
  /** Warstwy niewidoczne tylko w tym rzucie. */
  readonly hidden: readonly string[];
  /** Czy drukować obrys okna. */
  readonly border: boolean;
}

/**
 * Kształt bryły w jej własnym układzie. Niezmienny i współdzielony przez kopie; plik zapisuje go raz.
 * Siatka i krawędzie wystarczą do wyświetlania, więc rysunek z bryłami nie potrzebuje silnika.
 */
export interface Shape {
  /** Dokładna geometria z Open CASCADE (BinTools, base64); brak = sama siatka, np. z DXF. */
  readonly brep?: string;
  /** Wierzchołki x, y, z, …; każda ściana ma własne, żeby krawędzie były ostre. */
  readonly pos: readonly number[];
  /** Trójkąty: trójki numerów wierzchołków, od zewnątrz przeciwnie do ruchu wskazówek. */
  readonly idx: readonly number[];
  /** Krawędzie jako łamane x, y, z, … */
  readonly edges: readonly (readonly number[])[];
  /** Dokładna objętość i pole powierzchni; brak = liczone z siatki. */
  readonly volume?: number;
  readonly area?: number;
  readonly features?: readonly Feature[];
  /** Bryła jest skorupą i pamięta swoje wnętrze, żeby dało się zmienić grubość ścianek. */
  readonly hollow?: Hollow;
  /** Bryła jest pokrywą skorupy i pamięta, jak ją zrobiono, żeby mogła iść za skorupą. */
  readonly cover?: Cover;
  /** Bryła jest śrubą z normy. Każda zmiana kształtu odbiera jej to oznaczenie. */
  readonly screw?: ScrewMark;
}
/**
 * Skorupa w układzie i jednostkach kształtu. core to wycięte wnętrze (jak brep), gates punkty na otwartych ścianach, a around numery otworów
 * ślepych i kieszeni, wokół których idzie ścianka. soft: ktoś zaokrąglił krawędzie wnętrza. fixed mówi, czemu grubości nie da się już zmienić.
 */
export type Hollow = { readonly t: number } & (
  | { readonly core: string; readonly gates: readonly Vec3[]; readonly around: readonly number[]; readonly soft?: true; readonly fixed?: undefined }
  | { readonly fixed: 'rim' | 'draft'; readonly core?: undefined; readonly soft?: undefined });
/**
 * Pokrywa w układzie i jednostkach kształtu, tym samym co skorupa: wymiary, środek brzegu, na którym leży, kierunek na zewnątrz i pole jego obrysu.
 * ring to rant (jak brep); bez niego pokrywa jest samą płytą.
 */
export interface Cover {
  readonly plate: number; readonly height: number; readonly width: number; readonly gap: number;
  readonly at: Vec3; readonly n: Vec3; readonly area: number; readonly ring?: string; readonly bolts?: CoverBolts;
}
/**
 * Śruba z normy; długość w milimetrach. Kształt ma oś z i łeb u góry, a punkt zerowy tam, skąd mierzy się długość:
 * na wierzchu łba stożkowego (ISO 10642) albo pod łbem walcowym (ISO 4762) i sześciokątnym (ISO 4017).
 */
export interface ScrewMark { readonly norm: 'ISO 4762' | 'ISO 10642' | 'ISO 4017'; readonly size: string; readonly length: number }
/** Skręcenie pokrywy: wymiary, a w posts i holes numery elementów, które z niego powstały, w skorupie i w pokrywie. */
export interface CoverBolts {
  readonly post: number; readonly run: number; readonly count: number | null;
  readonly tap: Pick<Feature, 'd' | 'depth' | 'thread'>; readonly hole: Pick<Feature, 'd' | 'depth' | 'head'>;
  readonly posts: readonly number[]; readonly holes: readonly number[];
}
/** Gwint: oznaczenie, średnica zewnętrzna i rdzenia, długość od wejścia albo od dna pogłębienia walcowego (null = na całym walcu). */
export interface Thread { readonly name: string; readonly d: number; readonly core: number; readonly length: number | null }
/** Otwór albo nagwintowany czop, w układzie i jednostkach kształtu. Bryła jest dokładna, a to mówi, czym są jej walce. */
export interface Feature {
  /** pocket to kieszeń albo rowek, a boss nadlew; ich kształt opisuje slot, a d to szerokość. Nadlew rośnie w kierunku dir na wysokość depth. */
  readonly kind: 'hole' | 'stud' | 'pocket' | 'boss';
  /** Numer w obrębie bryły. Zostaje przy otworze, gdy zmienia się jego miejsce albo rozmiar. */
  readonly id?: number;
  /** Środek wejścia i kierunek w głąb. */
  readonly at: Vec3; readonly dir: Vec3;
  /** Średnica walca i jego koniec licząc od wejścia; null = na wylot. */
  readonly d: number; readonly depth: number | null;
  /** Dno płaskie, a nie stożek po wiertle. */
  readonly flat?: true;
  /** Koniec pierwszego walca, gdy otwór jest na wylot albo idzie przez kilka ścian; potrzebny do rysowania gwintu. */
  readonly reach?: number;
  /** Następne ściany, przez które przechodzi otwór: początek i koniec licząc od wejścia. */
  readonly walls?: readonly (readonly [number, number])[];
  /** Gdzie na fazie zaczyna się cienka linia gwintu, licząc od wejścia. */
  readonly lead?: number;
  readonly thread?: Thread;
  /** Pogłębienie walcowe albo stożkowe 90°. */
  readonly head?: { readonly kind: 'bore' | 'sink'; readonly d: number; readonly depth: number };
  readonly slot?: Slot;
  /** Nadlew, który przy powstaniu wszedł w gotowy materiał, więc nie da się go po prostu odciąć. */
  readonly merged?: true;
  /** Szyk, który zaczyna się od tego otworu. */
  readonly pattern?: HolePattern;
  /** Kopia otworu o numerze of na miejscu (i, j) jego szyku. */
  readonly copy?: { readonly of: number; readonly i: number; readonly j: number };
}
/**
 * Szyk otworów. Siatka: u i v to kroki w rzędzie i między rzędami. Okrąg: c to środek, t wektor styczny w otworze źródłowym, tak długi jak promień,
 * a sweep kąt od pierwszego do ostatniego otworu albo pełny. skip to miejsca, z których otwór usunięto.
 */
export type HolePattern = { readonly skip?: readonly (readonly [number, number])[] } & (
  | { readonly kind: 'grid'; readonly u: Vec3; readonly v: Vec3; readonly nu: number; readonly nv: number }
  | { readonly kind: 'ring'; readonly c: Vec3; readonly t: Vec3; readonly n: number; readonly sweep: number });
/** Kieszeń: kierunek długości, długość i promień naroży. use mówi, do czego służy; bore to promień otworu piasty, w którym jest rowek. */
export interface Slot { readonly u: Vec3; readonly length: number; readonly r: number; readonly use?: 'key' | 'hub'; readonly bore?: number;
  /** Dowolny kształt: obrys i wyspy w układzie kieszeni (x wzdłuż u, y wzdłuż dir × u). length i szerokość to wtedy jego gabaryt, a at leży w środku kieszeni. */
  readonly loops?: readonly Loop[];
  /** Pochylenie ścian w radianach: obrys na wejściu albo na podstawie nadlewu jest pełny, a dalej wzdłuż dir się zwęża. */
  readonly draft?: number;
  /** Z tym polem nadlew jest żebrem: loops to jego prostokąt na podstawie, a grzbiet biegnie prosto między końcami. */
  readonly rib?: Rib }
/**
 * Wysokości na początku (x = -length/2) i na końcu żebra. joined: ten koniec dochodzi do innej ściany; lap: o ile wchodzi za swój koniec,
 * żeby przylegać do niej całą grubością.
 */
export interface Rib { readonly h: readonly [number, number]; readonly joined?: readonly [boolean, boolean]; readonly lap?: readonly [number, number] }
/** Otwór w układzie rysunku i obiekt, do którego należy. */
export interface HoleAt { readonly owner: EntityId; readonly f: Feature }
export interface SolidEnt extends Common { readonly type: 'solid'; readonly shape: Shape; readonly m: Mat3D; /** Skorupa, na której leży ta pokrywa. */ readonly covers?: EntityId; /** Część pod łbem tej śruby i długość, jeśli wybrano ją ręcznie. */ readonly fastens?: { readonly part: EntityId; readonly length?: number } }

/** Odnośnik z opisem: strzałki prowadzą do załamania, a od niego w bok idzie pozioma półka z tekstem. */
export interface LeaderEnt extends Common {
  readonly type: 'leader';
  /** Miejsca, których dotyczy opis; co najmniej jedno. */
  readonly tips: readonly Vec[];
  /** Załamanie linii, czyli początek półki, albo środek kółka. */
  readonly at: Vec;
  readonly text: string;
  /** Koniec linii: strzałka na krawędzi (brak pola), kropka wewnątrz pola albo sama linia. */
  readonly end?: 'dot' | 'none';
  /** side = tekst obok krótkiej półki, circle = numer pozycji w kółku; brak = tekst nad półką. */
  readonly look?: 'side' | 'circle' | 'finish' | 'frame' | 'datum';
  /** Znak chropowatości; jest zawsze i tylko przy look = 'finish'. */
  readonly finish?: Finish;
  /** Opis otworu: tekst liczy się z bryły i zmienia razem z nią. */
  readonly hole?: true;
  /** Ramka tolerancji geometrycznej, tylko przy look = 'frame'. n to prostopadła do krawędzi, z której wychodzi strzałka. */
  readonly frame?: { readonly n?: number; readonly rows: readonly FrameRow[] };
  /** Oznaczenie bazy, tylko przy look = 'datum'; litera jest w polu text. */
  readonly datum?: { readonly n?: number };
  /** Strona opisu; brak = na zewnątrz od strzałek. */
  readonly side?: 'left' | 'right';
  /** Wielkość względem ustawień rysunku; brak = 1. */
  readonly size?: number;
  /** Obiekt, za którym idzie strzałka o danym numerze. */
  readonly links?: Readonly<Record<number, EntityId>>;
}

export type GeoKind = 'straight' | 'flat' | 'round' | 'cylinder' | 'line' | 'surface' | 'parallel' | 'square' | 'angle' | 'position' | 'coaxial' | 'symmetry' | 'runout' | 'total';
/** Wiersz ramki. value to napis z rysunku, np. „Ø0,05Ⓜ”, a refs to kolejne komórki baz. */
export interface FrameRow { readonly kind: GeoKind; readonly value: string; readonly refs: readonly string[] }

export interface Finish {
  /** Dowolna obróbka, obróbka z usuwaniem materiału albo bez niego. */
  readonly kind: 'any' | 'cut' | 'keep';
  /** Kierunek, w którym znak odstaje od krawędzi, w radianach. */
  readonly n?: number;
  /** Sposób obróbki nad kreską. */
  readonly method?: string;
  /** Znak zbiorczy: dotyczy wszystkich powierzchni bez własnego oznaczenia. */
  readonly all?: true;
  /** Znak zbiorczy trzyma się miejsca nad tabelką i wykazem. */
  readonly dock?: true;
}

/** Kolumna wykazu; szerokość w milimetrach papieru. */
export interface PartsCol { readonly title: string; readonly w: number; readonly ha?: 'center' }
/** Wykaz części: tabela, której pierwsza kolumna to numery pozycji z kółek na rysunku. */
export interface PartsEnt extends Common {
  readonly type: 'parts';
  /** Lewy róg przy nagłówku: dolny, gdy wiersze rosną w górę, a górny, gdy w dół. */
  readonly p: Vec;
  readonly cols: readonly PartsCol[];
  readonly rows: readonly (readonly string[])[];
  readonly up: boolean;
  /** Stoi nad tabelką rysunkową i przesuwa się razem z nią po zmianie formatu arkusza. */
  readonly dock?: true;
  /** Wiersze śrub, które wykaz liczy sam: numer pozycji i oznaczenie; null zamiast numeru, gdy wiersz usunięto. */
  readonly screws?: readonly { readonly pos: string | null; readonly mark: string }[];
  readonly size?: number;
}

/** Wiersz tabeli otworów. */
export interface HoleRow {
  /** Oznaczenie, np. A1: litera to rodzaj otworu. */
  readonly name: string;
  /** Środek od punktu zerowego i największy widoczny promień, w jednostkach modelu. */
  readonly x: number; readonly y: number; readonly r: number;
  readonly text: string;
  /** Otwory, które opisuje wiersz: obiekt i numer otworu w bryle. */
  readonly of: readonly (readonly [EntityId, number])[];
}
/** Tabela otworów widocznych na rzucie; zmienia się razem z bryłą. */
export interface HoleTableEnt extends Common {
  readonly type: 'holes';
  /** Lewy górny róg. */
  readonly p: Vec;
  readonly view: EntityId;
  /** Punkt zerowy na płaszczyźnie rzutu, w jednostkach modelu. */
  readonly zero: Vec;
  /** Punktem zerowym jest zawsze lewy dolny róg rzutu. */
  readonly corner?: true;
  readonly rows: readonly HoleRow[];
  /** Po ilu wierszach zaczyna się następna kolumna tabeli; brak = jedna. */
  readonly split?: number;
  readonly size?: number;
}

/** Dane obrazu, wspólne dla kopii; plik zapisuje je raz. */
export interface Picture {
  readonly name: string; readonly mime: 'image/png' | 'image/jpeg';
  /** Plik w base64; null = znamy tylko nazwę, np. z DXF, który trzyma obrazy osobno. */
  readonly data: string | null;
  /** Rozmiar w pikselach. */
  readonly w: number; readonly h: number;
}
/** Obraz rozpięty na wektorach: p to lewy dolny róg, u jego szerokość, v wysokość. Leży zawsze pod rysunkiem. */
export interface ImageEnt extends Common {
  readonly type: 'image'; readonly picture: Picture; readonly p: Vec; readonly u: Vec; readonly v: Vec;
  /** Wyblaknięcie podkładu od 0 do 0,95; brak = pełny kolor. */
  readonly fade?: number;
}

/** Bryły widziane z jednej strony, w jednostkach modelu na płaszczyźnie rzutu. Osie bez wysunięcia poza kształt. */
export interface Projection {
  readonly visible: readonly Curve[]; readonly hidden: readonly Curve[]; readonly axes: readonly Curve[];
  /** Osie, które na przekroju zasłania materiał; rysują się tylko razem z liniami niewidocznymi. */
  readonly behind?: readonly Curve[];
  /** Przecięte ściany do zakreskowania: obrys, otwory i numer części, od którego zależy kierunek kreskowania. */
  readonly cuts?: readonly { readonly part: number; readonly loops: readonly Path[] }[];
  /** Otwory brył z tego rzutu w układzie rysunku. Dzięki nim wymiary i opisy trafiają za swoim otworem. */
  readonly holes?: readonly HoleAt[];
  /** Cienkie linie gwintów; pole jest tylko wtedy, gdy bryły mają gwinty. */
  readonly threads?: { readonly visible: readonly Curve[]; readonly hidden: readonly Curve[] };
  readonly half?: HalfLine;
  /** Granice przekrojów cząstkowych w obrębie bryły i ustawienia, z których powstały. */
  readonly cutouts?: { readonly key: string; readonly edges: readonly Curve[] };
}

/** Półprzekrój. Oś dzieli rzut na prostej x = at albo y = at; side = 1 to przekrój po stronie większych współrzędnych. */
export interface Half {
  readonly axis: 'x' | 'y'; readonly side: 1 | -1;
  /** Miejsce osi na płaszczyźnie rzutu i płaszczyzna przekroju, liczona w stronę patrzącego; brak = środek bryły, także po jej zmianie. */
  readonly at?: number; readonly depth?: number;
}
/** Przekrój cząstkowy: obrys jako punkty gładkiej linii na płaszczyźnie rzutu. */
export interface Cutout {
  readonly pts: readonly Vec[];
  /** Płaszczyzna liczona w stronę patrzącego; brak = przez oś otworu hole, a bez niego przez środek bryły. */
  readonly depth?: number;
  /** Otwór (obiekt i numer w bryle), za którym idzie wyrwanie, i jego miejsce na rzucie w chwili, gdy powstało. */
  readonly hole?: readonly [EntityId, number]; readonly from?: Vec;
}
/** Oś półprzekroju, tak jak ją policzył silnik. */
export interface HalfLine extends Half {
  readonly at: number; readonly depth: number;
  /** Ustawienia, z których powstała. */
  readonly key: string;
  /** To oś obrotu bryły, więc wymiar w poprzek niej jest średnicą. */
  readonly round?: true;
}

/** Przekrój: to, co leży bliżej patrzącego niż płaszczyzna przez punkt through, jest odcięte. */
export interface Section extends Frame {
  readonly name: string; readonly through: Vec3;
  /** Rzut, na którym rysuje się linia przekroju. */
  readonly parent: EntityId;
  /** Kład: sam obrys cięcia, bez tego, co jest za płaszczyzną. beside stoi obok rzutu, a on na nim, w miejscu cięcia. */
  readonly profile?: 'beside' | 'on';
  /** Przekrój łamany: wierzchołki linii cięcia w kolejności. Płaszczyzna przez through zawiera jeden z odcinków, a pozostałe do niej dochodzą. */
  readonly path?: readonly Vec3[];
  /** Linia cięcia stoi w miejscu. Bez tego idzie za otworami, przez których środki przechodzi. */
  readonly fixed?: true;
}

/**
 * Rzut brył na arkuszu. Obiekt mówi tylko, co i skąd widać; linie liczy silnik i trzyma je Projections,
 * więc zmiana bryły ani jej cofnięcie nie zmieniają samego rzutu.
 */
/** Szczegół: koło wycięte z rzutu parent, pokazane w większej skali. Środek koła to punkt o tego rzutu. */
export interface Detail { readonly name: string; readonly parent: EntityId; /** Promień w jednostkach modelu. */ readonly r: number }
export interface ViewEnt extends Common {
  readonly type: 'view'; readonly look: LookName;
  /** Miejsce na papierze (mm), w które trafia punkt o. Wspólny punkt o utrzymuje rzuty w jednej linii. */
  readonly p: Vec; readonly o: Vec3;
  /** Mianownik skali: 50 = 1:50. */
  readonly scale: number;
  /** Bryły i wstawienia bloków z modelu; null = wszystkie widoczne. */
  readonly sources: readonly EntityId[] | null;
  /** Czy rysować krawędzie niewidoczne i osie. */
  readonly hidden: boolean; readonly axes: boolean;
  /** Z tym polem rzut jest przekrojem, a look nie ma znaczenia. */
  readonly section?: Section;
  /** Po jednej stronie osi widok, po drugiej przekrój. */
  readonly half?: Half;
  /** Przekroje cząstkowe: miejsca, w których widać wnętrze. */
  readonly cutouts?: readonly Cutout[];
  /** Z tym polem rzut pokazuje tylko koło z innego rzutu; look, section, half, cutouts i sources powtarza po nim. */
  readonly detail?: Detail;
  /** Fragmenty schowane na rzucie, w układzie jego płaszczyzny; części po obu stronach zsuwają się na papierze. */
  readonly breaks?: readonly ViewBreak[];
  /** Linia przerwania prosta z zygzakiem zamiast falistej. */
  readonly tear?: 'zigzag';
}
/** Schowany fragment rzutu od a do b (jednostki modelu) wzdłuż jednej z osi rzutu. */
export interface ViewBreak { readonly axis: 'x' | 'y'; readonly a: number; readonly b: number }

export type Entity =
  | LineEnt | PolylineEnt | CircleEnt | ArcEnt | EllipseEnt | PointEnt
  | TextEnt | HatchEnt | DimEnt | InsertEnt | ViewportEnt | SolidEnt | ViewEnt | ImageEnt | LeaderEnt | PartsEnt | HoleTableEnt;
export type EntityType = Entity['type'];

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** Obiekt bez identyfikatora; właściwości wspólne są opcjonalne i domyślnie bieżące. */
export type Draft = DistributiveOmit<Entity, keyof Common> & Partial<Omit<Common, 'id'>>;

export interface Layer {
  readonly name: string; readonly color: Color; readonly linetype: string; readonly weight: number;
  readonly visible: boolean; readonly locked: boolean; readonly print: boolean;
}

export interface BlockDef { readonly name: string; readonly base: Vec; readonly entities: readonly Entity[] }

/** Identyfikator przestrzeni modelu; arkusze mają własne, dodatnie identyfikatory. */
export const MODEL = 0;

/** Arkusz: kartka papieru w milimetrach, początek w lewym dolnym rogu. */
export interface Layout {
  readonly id: number; readonly name: string;
  /** Miejsce na pasku zakładek. */
  readonly order: number;
  readonly width: number; readonly height: number;
  /** Ramka i tabelka rysunkowa. */
  readonly frame: boolean;
  readonly title: string; readonly author: string; readonly date: string;
}
/** Arkusz razem z zawartością, w postaci do zapisu. */
export interface Sheet extends Layout { readonly entities: readonly Entity[] }

export type Units = 'mm' | 'cm' | 'm' | 'in' | 'ft';

export interface Settings {
  readonly units: Units;
  readonly currentLayer: string;
  /** Mianownik skali opisu: 50 oznacza rysunek 1:50. Od niej zależą wymiary i wzory linii. */
  readonly annoScale: number;
  /** Wysokość tekstu i strzałek wymiarowych w mm na papierze. */
  readonly dimText: number; readonly dimArrow: number;
  readonly decimals: number;
  /** Przecinek w wymiarach; brak = kropka, jak w rysunkach zapisanych, zanim pojawił się wybór. */
  readonly comma?: boolean;
  /** Długość jednostki wzoru dla typów linii wczytanych z pliku (LTSCALE). */
  readonly ltScale?: number;
  /** false = kreski w rzutach mają długość z modelu, a nie z papieru (PSLTSCALE = 0). */
  readonly ltPaper?: boolean;
}

/** Typ linii wczytany z pliku; długości w jednostkach wzoru, dodatnia = kreska, ujemna = przerwa, 0 = kropka. */
export interface Linetype { readonly name: string; readonly label: string; readonly dashes: readonly number[] }

export const DEFAULT_LAYER: Layer = {
  name: '0', color: 'fg', linetype: 'CONTINUOUS', weight: 0.25, visible: true, locked: false, print: true,
};

export const DEFAULT_SETTINGS: Settings = {
  units: 'mm', currentLayer: '0', annoScale: 1, dimText: 3.5, dimArrow: 3, decimals: 1, comma: true,
};

/** Ile milimetrów ma jednostka rysunku. */
export const UNIT_MM: Record<Units, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/** Milimetry w jednostce, w której DXF podaje wielkości na papierze: cal dla rysunków calowych. */
export const paperMm = (u: Units): number => (u === 'in' || u === 'ft' ? 25.4 : 1);

/** Milimetr na papierze wyrażony w jednostkach rysunku. */
export const paperUnit = (s: Settings): number => s.annoScale / UNIT_MM[s.units];
