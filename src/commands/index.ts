import type { CommandDef } from '../interaction/command';
import { DRAW } from './draw';
import { MODIFY, VIEW } from './modify';

export const COMMANDS: readonly CommandDef[] = [...DRAW, ...MODIFY, ...VIEW];
