export function paintToolIcon(cr, name, color = '#ff3822') {
    function line(...points) {
        cr.moveTo(points[0], points[1]);
        for (let i = 2; i < points.length; i += 2) cr.lineTo(points[i], points[i + 1]);
    }
    cr.setLineWidth(1.8);
    cr.setLineCap(1);
    cr.setLineJoin(1);
    cr.setSourceRGB(0.97, 0.96, 0.98);
    switch (name) {
    case 'Draw':
        line(4, 16, 15, 5, 19, 9, 8, 20, 3, 21, 4, 16);
        line(12.8, 7.2, 16.8, 11.2);
        break;
    case 'Ellipse':
        cr.save();
        cr.translate(12, 12);
        cr.scale(9, 6.5);
        cr.arc(0, 0, 1, 0, Math.PI * 2);
        cr.restore();
        break;
    case 'Arrow':
        line(4, 20, 19, 5);
        line(9, 5, 19, 5, 19, 15);
        break;
    case 'Rectangle':
        cr.rectangle(3, 5.5, 18, 13);
        break;
    case 'Text':
        line(4, 7, 4, 4.5, 20, 4.5, 20, 7);
        line(12, 4.5, 12, 20);
        line(8.5, 20, 15.5, 20);
        break;
    case 'Thickness':
        for (const [y, width] of [[5, 1], [11, 3], [18, 5]]) {
            cr.setLineWidth(width);
            line(4, y, 20, y);
            cr.stroke();
        }
        break;
    case 'Color':
        cr.moveTo(12, 2.5);
        cr.curveTo(10, 6, 5, 10, 5, 14);
        cr.curveTo(5, 23, 19, 23, 19, 14);
        cr.curveTo(19, 10, 14, 5.5, 12, 2.5);
        cr.closePath();
        cr.setSourceRGB(...[1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255));
        cr.fillPreserve();
        cr.setSourceRGB(0.97, 0.96, 0.98);
        break;
    case 'Copy':
        line(6, 16, 3.5, 16, 3.5, 3.5, 15, 3.5, 15, 6);
        cr.rectangle(8, 8, 12, 13);
        break;
    case 'Save':
        line(3.5, 3.5, 16.5, 3.5, 20.5, 7.5, 20.5, 20.5, 3.5, 20.5, 3.5, 3.5);
        line(7, 4, 7, 9, 15, 9, 15, 4);
        line(7, 20, 7, 14, 17, 14, 17, 20);
        break;
    case 'Cancel':
        line(6, 6, 18, 18);
        line(18, 6, 6, 18);
        break;
    }
    cr.stroke();
}
