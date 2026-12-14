/**
 * Phase 2 of the factory (docs/imagine.md, «Fábrica: roles y diseño»): the
 * role instructions, the design craft and the project conventions.
 */
export {
  ROLE_BRIEFS,
  VERIFIER_STANCE,
  createRoleInstructions,
  isCorrection,
  roleInstructions,
  type RoleBrief,
  type RoleInstructionsOptions,
} from './instructions';
export {
  CRAFT_FLOOR,
  DESIGN_MODES,
  DESIGN_SYSTEM_SPEC,
  DIRECTION_PROCESS,
  GENERIC_LOOKS,
  OVERUSED_FACES,
  REFUSE,
  VISUAL_RUBRIC,
  rubricLines,
  type DesignMode,
  type RubricItem,
} from './design';
export { CHROMIUM_PATH, PATHS, PORTS, PROJECT_CONVENTIONS, TOOL_GUIDE } from './conventions';
