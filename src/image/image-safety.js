import { FlowError, ErrorCodes } from '../utils/errors.js';
import { matchModelOption } from '../video/video-state.js';

/**
 * The checks flow_generate_image runs before it clicks Generate, kept pure so
 * they can be tested without a browser. Each one throws; passing all of them
 * is the only way to a click.
 *
 * @param {{chip: {mode: string|null, text?: string}, creditEstimate: number|null,
 *   model: string, modelShown: string}} staged - what Flow shows right now
 */
export function assertImageGenerateSafe({ chip, creditEstimate, model, modelShown }) {
  // The chip reads "Video · …" in Video mode, which is paid.
  if (chip.mode !== 'image') {
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
      `🚨 SAFETY BLOCK: Flow is in "${chip.mode}" mode, not image (chip: "${chip.text}"). ` +
      'Refusing to generate to avoid consuming paid video credits.');
  }
  // Only a shown estimate of exactly 0 proves the image is free.
  if (creditEstimate === null || creditEstimate === undefined) {
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
      '🚨 SAFETY BLOCK: Flow showed no credit estimate for this image, so it cannot be confirmed free. ' +
      'Refusing to generate.');
  }
  if (creditEstimate !== 0) {
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
      `🚨 SAFETY BLOCK: Flow says this image would use ${creditEstimate} credits. Refusing to generate.`,
      { creditEstimate });
  }
  if (!matchModelOption(model, [modelShown])) {
    throw new FlowError(ErrorCodes.MODEL_NOT_AVAILABLE,
      `Refusing to generate: Flow shows model "${modelShown}", requested "${model}".`);
  }
}
