import {hexToRgb} from './tool-icons.js';

function smoothPath(cr, points) {
    const [x, y] = points[0];
    const [endX, endY] = points.at(-1);
    cr.moveTo(x, y);
    let startX = x, startY = y;
    for (let i = 1; i < points.length - 1; i++) {
        const [px, py] = points[i];
        const [nx, ny] = points[i + 1];
        const mx = (px + nx) / 2, my = (py + ny) / 2;
        cr.curveTo((startX + 2 * px) / 3, (startY + 2 * py) / 3,
            (mx + 2 * px) / 3, (my + 2 * py) / 3, mx, my);
        startX = mx;
        startY = my;
    }
    cr.lineTo(endX, endY);
}

function freehand(cr, points) {
    if (points.length > 2) {
        smoothPath(cr, points);
        return;
    }
    const [[x, y], [endX, endY]] = [points[0], points.at(-1)];
    cr.moveTo(x, y);
    cr.lineTo(endX + 0.1, endY);
}

export function stepRadius(thickness) {
    return (11 + thickness * 1.5) * 0.8;
}

// Paints the marks drawn with cairo. Blur and Text marks are actors, see editor.js.
export function paintMark(cr, {tool, color, points, thickness = 2, number}) {
    const rgb = hexToRgb(color);
    cr.newPath();
    cr.setLineWidth(thickness);
    cr.setLineCap(1);
    cr.setLineJoin(1);
    cr.setSourceRGBA(...rgb, 1);
    const [x, y] = points[0];
    const [endX, endY] = points.at(-1);
    const dx = endX - x, dy = endY - y;
    switch (tool) {
    case 'Rectangle':
        cr.rectangle(Math.min(x, endX), Math.min(y, endY), Math.abs(dx), Math.abs(dy));
        break;
    case 'Ellipse':
        if (!dx || !dy)
            return;
        cr.save();
        cr.translate(x + dx / 2, y + dy / 2);
        cr.scale(Math.abs(dx / 2), Math.abs(dy / 2));
        cr.arc(0, 0, 1, 0, Math.PI * 2);
        cr.restore();
        break;
    case 'Pen':
        freehand(cr, points);
        break;
    case 'Highlighter':
        cr.setSourceRGBA(...rgb, 0.4);
        cr.setLineWidth(thickness * 3 + 8);
        cr.setLineCap(0);
        freehand(cr, points);
        break;
    case 'Step': {
        const r = stepRadius(thickness);
        cr.arc(x, y, r, 0, Math.PI * 2);
        cr.fillPreserve();
        cr.setSourceRGBA(1, 1, 1, 1);
        cr.setLineWidth(2);
        cr.stroke();
        const light = rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11 > 0.6;
        cr.setSourceRGBA(...light ? [0.09, 0.07, 0.1] : [1, 1, 1], 1);
        cr.selectFontFace('Sans', 0, 1);
        cr.setFontSize(r * 1.1);
        const text = String(number);
        const extents = cr.textExtents(text);
        cr.moveTo(x - extents.xBearing - extents.width / 2, y - extents.yBearing - extents.height / 2);
        cr.showText(text);
        cr.newPath();
        return;
    }
    default: {
        cr.moveTo(x, y);
        cr.lineTo(endX, endY);
        if (tool === 'Arrow') {
            const angle = Math.atan2(dy, dx);
            const head = Math.min(12 + thickness * 2.5, Math.hypot(dx, dy) * 0.45);
            for (const side of [-0.5, 0.5]) {
                cr.moveTo(endX, endY);
                cr.lineTo(endX - head * Math.cos(angle + side), endY - head * Math.sin(angle + side));
            }
        }
    }
    }
    cr.stroke();
}
