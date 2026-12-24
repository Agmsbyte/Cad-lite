import type { CommandDef } from '../interaction/command';
import { DRAW } from './draw';
import { MODIFY, VIEW } from './modify';
import { SOLIDS, SPACE } from './solids';
import { VIEWS } from './views';

export const COMMANDS: readonly CommandDef[] = [...DRAW, ...MODIFY, ...SOLIDS, ...VIEWS, ...VIEW, ...SPACE];
