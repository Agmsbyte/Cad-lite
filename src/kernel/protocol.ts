import type { Path } from '../geometry/curves';
import type { OpenCutout } from '../document/cutout';
import type { Frame } from '../document/looks';
import type { Unfold } from '../document/steps';
import type { Mat3D, Vec3 } from '../geometry/mat3d';
import type { Cover, ScrewMark, Feature, Half, Hollow, Projection, Shape, Slot } from '../document/types';
import type { Vec } from '../geometry/vec';

/** Pełna elipsa: środek, dłuższa półoś i stosunek półosi (najwyżej 1). */
export interface Oval { readonly c: Vec; readonly major: Vec; readonly ratio: number }
export type Loop = Path | Oval;
export const isOval = (l: Loop): l is Oval => 'ratio' in l;
/** Zamknięty obrys z otworami, na płaszczyźnie rysunku. */
export interface Profile { readonly outer: Loop; readonly holes: readonly Loop[] }
/** Dokładny kształt razem z położeniem w rysunku. */
export interface Placed { readonly brep: string; readonly m: Mat3D; readonly features?: readonly Feature[]; readonly hollow?: Hollow; readonly cover?: Cover; /** Śruba: wzdłuż osi się jej nie przecina. */ readonly screw?: true; /** Gotowa siatka kształtu, żeby silnik nie liczył jej drugi raz. */ readonly mesh?: Pick<Shape, 'pos' | 'idx'> }
/** Otwór do wywiercenia, w jednostkach rysunku. Pogłębienie stożkowe ma zawsze 90°. */
export type HoleSpec = Pick<Feature, 'd' | 'depth' | 'flat' | 'thread' | 'head'> & { /** Z tym polem to kieszeń albo rowek. */ readonly slot?: Omit<Slot, 'u'>; /** Nadlew zamiast kieszeni. */ readonly boss?: true };
/** Dowolny punkt osi i kierunek w głąb. Z numerem zastępuje otwór, który już jest, i zaczyna się na powierzchni najbliższej punktowi p. */
export interface HoleSpot { readonly p: Vec3; readonly dir: Vec3; readonly id?: number; /** Kierunek długości kieszeni. */ readonly u?: Vec3; /** Miejsce otworu w szyku. */ readonly tie?: Pick<Feature, 'pattern' | 'copy'>; /** Nowy nadlew staje na ścianie najbliższej punktowi p, a nie na pierwszej od zewnątrz. */ readonly near?: true }
/** Walec w układzie bryły: końce na osi, promień i czy to otwór. */
export interface Cylinder { readonly a: Vec3; readonly b: Vec3; readonly r: number; readonly inner: boolean }

/** Pokrywa: grubość płyty, wysokość i grubość rantu oraz luz między rantem a ścianką, w jednostkach rysunku. height 0 = bez rantu. */
export interface Lid { readonly plate: number; readonly height: number; readonly width: number; readonly gap: number }

/**
 * Skręcenie pokrywy, w jednostkach rysunku: średnica słupka, otwór z gwintem w słupku (głębokość wiercenia skraca się w płytkiej skorupie),
 * wybieg wiertła za gwintem i otwór w pokrywie. count to liczba śrub po obwodzie; null stawia je w narożach.
 */
export interface Bolts { readonly post: number; readonly tap: HoleSpec; readonly run: number; readonly hole: HoleSpec; readonly count: number | null }

export type Job =
  | { op: 'extrude'; profiles: readonly Profile[]; height: number }
  | { op: 'revolve'; profiles: readonly Profile[]; axis: readonly [Vec, Vec]; angle: number }
  | { op: 'box'; w: number; d: number; h: number }
  | { op: 'cylinder'; r: number; h: number }
  | { op: 'sphere'; r: number }
  /** subtract: od brył a odejmuje b; w pozostałych a i b liczą się razem. */
  | { op: 'union' | 'subtract' | 'intersect'; a: readonly Placed[]; b: readonly Placed[] }
  /** Zaokrąglenie albo faza. edges to krawędzie z kształtu bryły, size w jednostkach rysunku; wynik zostaje w układzie bryły. */
  | { op: 'fillet' | 'chamfer'; a: Placed; edges: readonly (readonly number[])[]; size: number }
  /** Pochylenie ścian o kąt w radianach. Ściany mają numery z siatki kształtu; bez base kąt liczy się od spodu bryły w rysunku. */
  | { op: 'draft'; a: Placed; faces: readonly number[]; angle: number; base?: number }
  /** Wydrążenie do ścianek grubości t. faces to numery ścian, które mają zostać otwarte. */
  | { op: 'shell'; a: Placed; faces: readonly number[]; t: number }
  /** Śruba z normy; k to jednostki rysunku w milimetrze. */
  | { op: 'screw'; mark: ScrewMark; k: number }
  /** Pokrywa otwarcia. face to numer płaskiego brzegu; bez niego brzeg znajduje się sam, gdy skorupa ma jedno otwarcie. */
  | ({ op: 'lid'; a: Placed; face?: number } & Lid)
  /** Skręcenie skorupy (a) z pokrywą (b); wracają obie bryły. */
  | ({ op: 'bolt'; a: Placed; b: Placed } & Bolts)
  /**
   * Skorupa i jej pokrywy po zmianie: nowej grubości (t), wymiarów pokrywy (lid) albo śrub (bolts; null je usuwa). Bez zmian samo dopasowanie.
   * Wracają wszystkie bryły w tej samej kolejności. Przy zmianie grubości to, czego nie da się dopasować, zostaje, a failed mówi dlaczego.
   */
  | { op: 'refit'; a: Placed; lids: Placed[]; t?: number; lid?: Lid; bolts?: Bolts | null }
  /** Nowa grubość ścianek bryły, która pamięta swoje wnętrze. */
  | { op: 'reshell'; a: Placed; t: number }
  /** Numery ścian prostopadłych do podstawy, które da się pochylić razem. */
  | { op: 'walls'; a: Placed; base?: number }
  /** Miejsca są w układzie rysunku; wynik zostaje w układzie bryły. */
  | { op: 'hole'; a: Placed; spec?: HoleSpec; spots: readonly HoleSpot[]; /** Numery otworów do zasypania. */ drop?: readonly number[] }
  | { op: 'cylinders'; a: Placed }
  /** Cechy zmierzone na kształcie, bez zmiany samego kształtu. */
  | { op: 'survey'; a: Placed }
  /** Znane otwory i te, które da się odczytać z samej bryły. */
  | { op: 'recognize'; a: Placed }
  /** cut: punkt płaszczyzny przekroju, prostopadłej do kierunku patrzenia. */
  | { op: 'project'; a: readonly Placed[]; frame: Frame; cut?: Vec3; /** Kład: sam obrys cięcia. */ only?: true; /** Przekrój łamany. */ unfold?: Unfold; half?: Half; cutouts?: { readonly key: string; readonly list: readonly OpenCutout[] } }
  /** toMm i fromMm: ile milimetrów ma jednostka rysunku. */
  | { op: 'stepOut'; a: readonly Placed[]; toMm: number }
  | { op: 'stepIn'; text: string; fromMm: number };

/** hand: śruby zmieniano ręcznie i zostały; rim i plate: rant albo płyta powstały od nowa, bez dorobionych w nich zaokrągleń. */
export type FitNote = 'hand' | 'rim' | 'plate';
export interface JobResult { shapes?: Shape[]; notes?: FitNote[]; /** Czego nie dało się dopasować do nowej grubości. */ failed?: { what: 'lid' | 'bolts'; why: string }; /** Najcieńsze miejsce skorupy, gdy w narożach jest cieńsza niż gdzie indziej. */ least?: number; text?: string; projection?: Projection; cylinders?: Cylinder[]; features?: Feature[]; faces?: number[]; /** Miejsca kształtów z pliku STEP; ta sama część bywa w kilku. */ places?: { shape: number; m: Mat3D }[]; /** Bryły z pliku STEP, które są w nim uszkodzone: wczytane jako siatka i pominięte. */ damaged?: { meshed: number; skipped: number } }

/** Błąd zrozumiały dla użytkownika. */
export class KernelError extends Error {}
