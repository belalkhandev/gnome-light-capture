export function paintMark(cr, {tool, color, points, thickness = 3}) {
    cr.setLineWidth(thickness);
    const rgb = [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16) / 255);
    cr.setSourceRGBA(...rgb, 1);
    const [x, y] = points[0];
    const [endX, endY] = points.at(-1);
    const dx = endX - x, dy = endY - y;
    if (tool === 'Rectangle') {
        cr.rectangle(Math.min(x, endX), Math.min(y, endY), Math.abs(dx), Math.abs(dy));
    } else if (tool === 'Ellipse' && dx && dy) {
        cr.save();
        cr.translate(x + dx / 2, y + dy / 2);
        cr.scale(Math.abs(dx / 2), Math.abs(dy / 2));
        cr.arc(0, 0, 1, 0, Math.PI * 2);
        cr.restore();
    } else if (tool === 'Draw' && points.length > 2) {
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
    } else {
        cr.moveTo(x, y);
        for (const point of points) cr.lineTo(...point);
        if (!dx && !dy && points.length === 1) cr.lineTo(x + 0.1, y);
        if (tool === 'Arrow') {
            const angle = Math.atan2(dy, dx);
            const head = Math.min(15, Math.hypot(dx, dy) * 0.45);
            for (const side of [-0.55, 0.55]) {
                cr.moveTo(endX, endY);
                cr.lineTo(endX - head * Math.cos(angle + side), endY - head * Math.sin(angle + side));
            }
        }
    }
    cr.stroke();
}
