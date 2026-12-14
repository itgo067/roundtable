/**
 * Brand primitives of the product register, shared by every surface:
 *   Marca        the mark (ring + cobalt stake); 20px next to «Roundtable» in the bar
 *   Anillo       progress and state with the brand ring (16px strip, 28px Plan)
 *   FirmaDeMesa  the mesa's signature, one arc per model (Historial, tabs)
 *   voiceOf      the fixed voice of a model family (Claude 1 … DeepSeek 5)
 * The loud brand register (cobalt fields, poster ring) lives only outside the
 * product (apps/landing).
 */
export { BrandMark as Marca, BrandLockup } from '../ui/BrandMark';
export { Anillo, type AnilloState } from './Anillo';
export { FirmaDeMesa, firmaArcs, type FirmaSeat, type FirmaArc } from './FirmaDeMesa';
export { voiceOf, voiceColor, modelVoiceColor, type Voice } from './voices';
