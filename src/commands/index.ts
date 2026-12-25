import type { CommandDef } from '../interaction/command';
import { DRAW } from './draw';
import { IMAGES } from './images';
import { LEADERS } from './leaders';
import { HOLE_PATTERN } from './holePattern';
import { POCKETS } from './pockets';
import { PROFILE } from './profile';
import { HOLE_TABLE } from './holeTable';
import { PARTS } from './parts';
import { GTOL } from './gtol';
import { HOLE_EDITS } from './holeEdit';
import { HOLES } from './holes';
import { TOLERANCES } from './tolerance';
import { MODIFY, VIEW } from './modify';
import { SOLIDS, SPACE } from './solids';
import { UNDERLAYS } from './underlay';
import { VIEWS } from './views';

export const COMMANDS: readonly CommandDef[] = [...DRAW, ...TOLERANCES, ...GTOL, ...LEADERS, ...PARTS, ...IMAGES, ...UNDERLAYS, ...MODIFY, ...SOLIDS, ...HOLES, ...HOLE_EDITS, ...POCKETS, ...PROFILE, ...HOLE_PATTERN, ...HOLE_TABLE, ...VIEWS, ...VIEW, ...SPACE];
