// Icons for the editor's drawing tools, painted on a 24 px grid with 1.75 px round strokes.
// Copy, Save, Close, Undo and Redo use the icon theme instead (see THEME_ICONS in editor.js).

const INK = [0.95, 0.94, 0.96];

export function hexToRgb(color) {
    return [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255);
}

export function paintToolIcon(cr, name, color = '#ff3b30') {
    function line(...points) {
        cr.moveTo(points[0], points[1]);
        for (let i = 2; i < points.length; i += 2)
            cr.lineTo(points[i], points[i + 1]);
    }
    function roundRect(x, y, width, height, r) {
        cr.newSubPath();
        cr.arc(x + width - r, y + r, r, -Math.PI / 2, 0);
        cr.arc(x + width - r, y + height - r, r, 0, Math.PI / 2);
        cr.arc(x + r, y + height - r, r, Math.PI / 2, Math.PI);
        cr.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
        cr.closePath();
    }
    cr.setLineWidth(1.75);
    cr.setLineCap(1);
    cr.setLineJoin(1);
    cr.setSourceRGB(...INK);
    switch (name) {
    case 'Move':
        line(8, 13, 8, 5.5);
        cr.arc(9.5, 5.5, 1.5, Math.PI, Math.PI * 2);
        cr.lineTo(11, 12);
        line(11, 11.5, 11, 4);
        cr.arc(12.5, 4, 1.5, Math.PI, Math.PI * 2);
        cr.lineTo(14, 11.5);
        line(14, 11.5, 14, 5.5);
        cr.arc(15.5, 5.5, 1.5, Math.PI, Math.PI * 2);
        cr.lineTo(17, 11.5);
        line(17, 10);
        cr.arc(18.5, 10, 1.5, Math.PI, Math.PI * 2);
        cr.lineTo(20, 14.5);
        cr.arc(13.5, 14.5, 6.5, 0, Math.PI / 2);
        cr.lineTo(12.3, 21);
        cr.curveTo(10.4, 21, 8.7, 20.1, 7.6, 18.7);
        cr.lineTo(4.6, 14.8);
        cr.curveTo(4, 14, 4.3, 12.9, 5.2, 12.6);
        cr.curveTo(5.9, 12.4, 6.5, 12.6, 7, 12.8);
        cr.lineTo(8, 15);
        break;
    case 'Select':
        line(6.5, 3.5, 6.5, 19, 10.3, 15.4, 13, 21, 15.6, 19.9, 13, 14.2, 18.2, 14.2);
        cr.closePath();
        break;
    case 'Pin':
        line(8, 3.5, 16, 3.5);
        line(9.5, 3.5, 9.5, 9.5, 6.5, 14, 17.5, 14, 14.5, 9.5, 14.5, 3.5);
        line(12, 14, 12, 20.5);
        break;
    case 'CopyText':
        line(4, 8, 4, 4, 8, 4);
        line(16, 4, 20, 4, 20, 8);
        line(20, 16, 20, 20, 16, 20);
        line(8, 20, 4, 20, 4, 16);
        line(8.5, 8.5, 15.5, 8.5);
        line(12, 8.5, 12, 16);
        break;
    case 'More':
        for (const x of [6, 12, 18]) {
            cr.newSubPath();
            cr.arc(x, 12, 1.6, 0, Math.PI * 2);
        }
        cr.fill();
        return;
    case 'Pen':
        line(15.5, 4.5, 19.5, 8.5, 9, 19, 4, 20, 5, 15);
        cr.closePath();
        line(13.5, 6.5, 17.5, 10.5);
        break;
    case 'Highlighter':
        line(15, 3.5, 20.5, 9, 13, 16.5, 7.5, 11);
        cr.closePath();
        line(7.5, 11, 5, 13.5, 5, 17, 8.5, 17, 11, 14.5);
        cr.stroke();
        cr.setLineWidth(2.6);
        line(4, 21, 13, 21);
        break;
    case 'Line':
        line(5, 19, 19, 5);
        break;
    case 'Arrow':
        line(5, 19, 19, 5);
        line(10, 5, 19, 5, 19, 14);
        break;
    case 'Rectangle':
        roundRect(3.5, 5.5, 17, 13, 2);
        break;
    case 'Ellipse':
        cr.save();
        cr.translate(12, 12);
        cr.scale(8.5, 6.5);
        cr.arc(0, 0, 1, 0, Math.PI * 2);
        cr.restore();
        break;
    case 'Text':
        line(5, 7.5, 5, 5, 19, 5, 19, 7.5);
        line(12, 5, 12, 19);
        line(9, 19, 15, 19);
        break;
    case 'Step':
        cr.arc(12, 12, 8.5, 0, Math.PI * 2);
        line(10.5, 9.5, 12.5, 8, 12.5, 16);
        line(10.5, 16, 14.5, 16);
        break;
    case 'Blur':
        cr.save();
        roundRect(4, 4, 16, 16, 2);
        cr.clip();
        for (let i = 0; i < 4; i++) {
            for (let j = 0; j < 4; j++) {
                if ((i + j) % 2)
                    cr.rectangle(4 + i * 4, 4 + j * 4, 4, 4);
            }
        }
        cr.fill();
        cr.restore();
        roundRect(4, 4, 16, 16, 2);
        break;
    case 'AutoBlur':
        cr.save();
        cr.translate(1, 5);
        cr.scale(0.75, 0.75);
        roundRect(4, 4, 16, 16, 2);
        cr.clip();
        for (let i = 0; i < 4; i++) {
            for (let j = 0; j < 4; j++) {
                if ((i + j) % 2)
                    cr.rectangle(4 + i * 4, 4 + j * 4, 4, 4);
            }
        }
        cr.fill();
        cr.restore();
        cr.save();
        cr.translate(1, 5);
        cr.scale(0.75, 0.75);
        roundRect(4, 4, 16, 16, 2);
        cr.restore();
        cr.stroke();
        line(18.5, 2, 18.5, 9);
        line(15, 5.5, 22, 5.5);
        break;
    case 'Timer':
        cr.arc(12, 13.5, 7.5, 0, Math.PI * 2);
        line(12, 9.5, 12, 13.5, 14.5, 16);
        line(9.5, 2.5, 14.5, 2.5);
        break;
    case 'Screen':
        roundRect(3, 4, 18, 12, 2);
        line(8, 20, 16, 20);
        line(12, 16, 12, 20);
        break;
    case 'Window':
        roundRect(3, 5, 18, 14, 2);
        line(3, 9, 21, 9);
        break;
    case 'Area':
        line(4, 8, 4, 4, 8, 4);
        line(16, 4, 20, 4, 20, 8);
        line(20, 16, 20, 20, 16, 20);
        line(8, 20, 4, 20, 4, 16);
        break;
    case 'Color':
        cr.moveTo(12, 3.5);
        cr.curveTo(10, 6.8, 6, 10.3, 6, 14);
        cr.arcNegative(12, 14, 6, Math.PI, 0);
        cr.curveTo(18, 10.3, 14, 6.8, 12, 3.5);
        cr.closePath();
        cr.setSourceRGB(...hexToRgb(color));
        cr.fillPreserve();
        cr.setSourceRGB(...INK);
        break;
    case 'Width':
        for (const [y, width] of [[6, 1], [12, 2.5], [18.5, 4]]) {
            cr.setLineWidth(width);
            line(4.5, y, 19.5, y);
            cr.stroke();
        }
        break;
    }
    cr.stroke();
}
