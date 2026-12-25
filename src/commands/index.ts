import type { CommandDef } from '../interaction/command';
import { DRAW } from './draw';
import { IMAGES } from './images';
import { LEADERS } from './leaders';
import { PARTS } from './parts';
import { TOLERANCES } from './tolerance';
import { MODIFY, VIEW } from './modify';
import { SOLIDS, SPACE } from './solids';
import { UNDERLAYS } from './underlay';
import { VIEWS } from './views';

export const COMMANDS: readonly CommandDef[] = [...DRAW, ...TOLERANCES, ...LEADERS, ...PARTS, ...IMAGES, ...UNDERLAYS, ...MODIFY, ...SOLIDS, ...VIEWS, ...VIEW, ...SPACE];
