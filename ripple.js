// Click ripple: one red ring that grows from 8 to 34 px and fades out.
export const RIPPLE_DURATION = 600;
export const RIPPLE_SIZE = 80;
export const RIPPLE_COLOR = [255, 59, 48];
export const RIPPLE_WIDTH = 3;

export function rippleRadii(progress) {
    return [8 + 26 * progress];
}
