export const RIPPLE_DURATION = 600;
export const RIPPLE_SIZE = 64;
export const RIPPLE_COLOR = [255, 189, 72];

const RINGS = 2;

export function rippleRadii(progress) {
    const radii = [];
    for (let ring = 0; ring < RINGS; ring++) {
        const local = Math.min(1, Math.max(0, (progress - ring * 0.2) / 0.8));
        if (local > 0)
            radii.push(5.1 + 25.5 * (1 - (1 - local) ** 2));
    }
    return radii;
}
