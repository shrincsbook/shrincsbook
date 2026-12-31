/* ShrincsCat's trading desk (/desk), drawn the way the SHRINCLES are: a flat backdrop, thick dark outlines, one lit edge, a checkered shadow and square
   glowing eyes. Everything is a small grid of pixels made here, and each pixel is shown as characters on a tinted tile (or plain, with the button). */
(function () {
  const INK = [12, 9, 14], CREAM = [232, 222, 200], WALL = { purple: [74, 38, 140], turquoise: [14, 122, 116], orange: [214, 92, 22], black: [10, 9, 12] };
  // base, shade, light, glowing edge
  const MAT = {
    cat: [[30, 108, 106], [13, 62, 66], [70, 172, 160], [120, 232, 208]], vest: [[44, 42, 58], [25, 23, 36], [82, 80, 104], [120, 112, 140]], wood: [[126, 58, 32], [80, 33, 22], [176, 92, 46], [226, 140, 70]],
    metal: [[92, 90, 98], [58, 56, 66], [140, 138, 146], [190, 190, 196]], bone: [[198, 186, 164], [140, 126, 108], [232, 224, 206], [250, 246, 232]], blood: [[132, 30, 44], [80, 16, 28], [186, 62, 70], [240, 120, 104]],
    gold: [[190, 126, 28], [116, 70, 14], [236, 178, 60], [255, 226, 130]], moss: [[52, 92, 56], [28, 52, 34], [96, 148, 92], [150, 210, 120]], abyss: [[28, 52, 82], [14, 28, 50], [56, 94, 136], [110, 190, 220]]
  };
  const GREEN = [95, 220, 140], RED = [255, 96, 80], AMBER = [255, 178, 60], CYAN = [95, 232, 216], PALE = [222, 255, 250], EMBER = [255, 110, 30];
  const FONT = { A: '757 55', B: '656 56', C: '744 47', H: '557 55', I: '722 27', K: '556 55', M: '577 55', N: '755 55', O: '755 57', P: '757 44', R: '756 55', S: '747 17', T: '722 22', $: '367 36', 0: '755 57', 1: '262 27', 2: '717 47', 3: '717 17', 4: '557 11', 5: '747 17', 6: '747 57', 7: '711 11', 8: '757 57', 9: '757 17', '.': '000 02', '-': '007 00', '+': '027 20', ' ': '000 00', E: '746 47', L: '444 47', D: '655 56', Z: '712 47', z: '071 27' };

  function create(el, reduced) {
    const cv = document.createElement('canvas'), g = cv.getContext('2d'); el.prepend(cv);
    let W = 1, H = 1, cell = 8, ox = 0, oy = 0, buf = new Int32Array(1), was = new Int32Array(1), wall = WALL.purple, ascii = true;
    const pack = (c) => c[0] << 16 | c[1] << 8 | c[2];
    const px = (x, y, c) => { x = Math.round(x) - ox; y = Math.round(y) - oy; if (x >= 0 && x < W && y >= 0 && y < H) buf[y * W + x] = pack(c); };
    const box = (x0, y0, x1, y1, c) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) px(x, y, c); };
    const write = (s, x, y, c) => { for (const ch of s) { const r = (FONT[ch] || FONT[' ']).replace(' ', ''); for (let j = 0; j < 5; j++) for (let i = 0; i < 3; i++) if (+r[j] >> (2 - i) & 1) px(x + i, y + j, c); x += 4; } };

    // ---------- one drawing rule for everything: fill a grid, then it gets its outline, its lit edge and its checkered shadow ----------
    function shape(w, h, draw, lit = true) {
      const G = Array.from({ length: h + 2 }, () => new Array(w + 2).fill(0)), CUT = [0, 1, 2, 3, 5, 7];
      const S = { set(x, y, c) { if (x >= 0 && x < w && y >= 0 && y < h) G[y + 1][x + 1] = c; }, get: (x, y) => (G[y + 1] || [])[x + 1] || 0,
        r(x0, y0, x1, y1, c = 1, cut = 0) { for (let y = y0; y <= y1; y++) { const k = cut ? CUT[Math.min(5, Math.max(0, cut - Math.min(y - y0, y1 - y)))] : 0; for (let x = x0 + k; x <= x1 - k; x++) S.set(x, y, c); } },
        m(x0, y0, x1, y1, c = 1, cut = 0) { S.r(x0, y0, x1, y1, c, cut); S.r(w - 1 - x1, y0, w - 1 - x0, y1, c, cut); } };
      draw(S); const at = (x, y) => (G[y] || [])[x] || 0, out = [];
      for (let y = 0; y < h + 2; y++) for (let x = 0; x < w + 2; x++) {
        let c = G[y][x];
        if (!c) { if (at(x - 1, y) || at(x + 1, y) || at(x, y - 1) || at(x, y + 1)) out.push([x - 1, y - 1, INK]); continue; }
        if (c === 1 && lit) { const d = (x - w / 2) * .5 + (y - h / 2); if (!at(x, y - 1) || (!at(x - 1, y) && x < w / 2)) c = 9; else if (d > h * .3 || (d > h * .1 && (x + y) % 2 === 0)) c = 2; }
        out.push([x - 1, y - 1, c]);
      }
      return out;
    }
    // codes: 1 body 2 shade 3 light 9 lit edge; a list is a colour of its own
    const stamp = (s, x, y, mat) => { for (const [i, j, c] of s) px(x + i, y + j, Array.isArray(c) ? c : mat[c === 9 ? 3 : c - 1] || mat[0]); };

    // ---------- the cat ----------
    const FUR = MAT.cat, SHIRT = CREAM, SHIRT2 = [176, 164, 146], TIE = MAT.blood[2], TIE2 = MAT.blood[0], NOSE = [226, 112, 104];
    const catBody = shape(48, 40, (s) => {
      s.r(10, 0, 37, 39, MAT.vest[0], 4); for (let x = 12; x < 37; x += 4) s.r(x, 4, x, 39, MAT.vest[2]);
      s.r(28, 8, 37, 39, MAT.vest[1], 0); for (let x = 28; x < 37; x += 4) s.r(x, 8, x, 39, MAT.vest[0]); s.r(10, 4, 10, 39, MAT.vest[3]);
      for (let q = 0; q < 11; q++) { s.r(17 + Math.floor(q * .6), 2 + q, 30 - Math.floor(q * .6), 2 + q, SHIRT); s.set(30 - Math.floor(q * .6), 2 + q, SHIRT2); }
      s.r(22, 2, 25, 4, TIE); for (let q = 0; q < 12; q++) s.r(22 - (q > 3), 5 + q, 25 + (q > 3), 5 + q, q % 3 ? TIE : TIE2); s.r(23, 17, 24, 17, TIE);
      s.r(23, 21, 24, 22, MAT.gold[2]);
    }, false);
    const TAIL = [0, 1, 2, 3].map((k) => shape(16, 34, (s) => { for (let q = 0; q < 30; q++) { const a = Math.round(Math.sin(q * .16 + k * .8) * (q / 30) * 3.2); s.r(6 + a, 33 - q, 9 + a, 33 - q); if (q > 25) s.r(6 + a, 33 - q, 9 + a, 33 - q, 3); } }));
    const heads = new Map();
    function head(eyes, mouth, look, twitch) {
      const k = [eyes, mouth, look, twitch].join(); if (heads.has(k)) return heads.get(k);
      const s = shape(48, 33, (s) => {
        const ear = (top) => { for (let q = 0; q < 12; q++) s.r(6, top + q, 6 + Math.floor(q * 9 / 11), top + q); s.r(8, top + 7, 10, top + 11, [150, 66, 84]); s.r(9, top + 5, 9, top + 7, [150, 66, 84]); };
        ear(twitch ? 1 : 0); { const G2 = []; for (let q = 0; q < 12; q++) G2.push([41 - Math.floor(q * 9 / 11), q, 41]); for (const [a, y, b] of G2) s.r(a, y, b, y); s.r(37, 7, 39, 11, [112, 44, 66]); s.r(38, 5, 38, 7, [112, 44, 66]); }
        s.r(5, 9, 42, 31, 1, 4);
        s.m(6, 20, 9, 20, 2); s.m(6, 23, 8, 23, 2);   // stripes
        s.r(22, 21, 25, 21, NOSE); s.r(23, 22, 24, 22, NOSE);
        const M = INK;
        if (mouth === 'talk') { s.r(20, 25, 27, 27, M, 1); s.set(21, 25, CREAM); s.set(26, 25, CREAM); s.r(22, 27, 25, 27, MAT.blood[2]); }
        else if (mouth === 'grin') { s.r(18, 25, 29, 25, M); s.set(17, 24, M); s.set(30, 24, M); s.r(18, 26, 29, 26, M); for (const x of [19, 22, 25, 28]) s.set(x, 26, CREAM); s.r(20, 27, 21, 28, CREAM); s.r(26, 27, 27, 28, CREAM); }
        else if (mouth === 'blow') s.r(22, 25, 25, 26, M);
        else { s.r(18, 25, 29, 25, M); s.set(17, 24, M); s.set(30, 24, M); s.r(20, 26, 21, 27, CREAM); s.r(26, 26, 27, 27, CREAM); }
        for (const side of [0, 1]) { const x = side ? 30 : 12;
          if (eyes === 'shut') { s.r(x, 18, x + 5, 18, AMBER); continue; }
          s.r(x, 15, x + 5, 20, AMBER); s.r(x + 2 + look, 16, x + 3 + look, 19, INK); s.r(x, 15, x + 1, 16, [255, 242, 200]);
          if (eyes === 'sly') s.r(x, 15, x + 5, 16, 1); }
      });
      heads.set(k, s); return s;
    }
    const VISOR = shape(44, 3, (s) => { s.r(1, 0, 42, 0, [18, 76, 48]); s.r(0, 1, 43, 2, [44, 186, 112]); s.r(1, 1, 17, 1, [150, 240, 180]); s.r(26, 2, 43, 2, [24, 128, 78]); }, false).filter(([x, y, c]) => c !== INK || x < 0 || x > 43);
    const PAW = shape(11, 8, (s) => { s.r(0, 0, 10, 2, SHIRT); s.r(7, 0, 10, 2, SHIRT2); s.r(0, 3, 10, 3, MAT.blood[2]); s.r(1, 4, 9, 7, 1, 1); s.set(3, 7, INK); s.set(6, 7, INK); });

    // ---------- the desk and what is on it ----------
    const SCREEN = shape(23, 21, (s) => { s.r(0, 0, 22, 16, 1, 2); s.r(4, 4, 17, 5, 2); s.r(4, 8, 17, 9, 2); s.r(4, 12, 17, 13, 2); s.r(7, 17, 15, 18, 2); s.r(4, 19, 18, 20, 3); });
    const LAMP = [0, 1].map((k) => shape(25, 25, (s) => { const G2 = k ? [255, 214, 120] : [255, 196, 90]; s.r(8, 11, 16, 23, CREAM); s.r(14, 11, 16, 23, SHIRT2); s.r(6, 22, 18, 24, CREAM, 1); s.r(0, 0, 24, 11, 1, 5); s.r(1, 11, 23, 12, 2); s.r(3, 6, 5, 8, G2, 1); s.r(19, 6, 21, 8, G2, 1); s.r(11, 2, 13, 4, G2, 1); s.r(7, 8, 8, 9, G2); s.r(16, 8, 17, 9, G2); s.r(10, 15, 10, 18, INK); s.r(14, 15, 14, 18, INK); s.set(10, 15, PALE); s.set(14, 15, PALE); }));
    const JAR = shape(17, 25, (s) => { s.r(2, 0, 14, 2, MAT.wood[2]); s.r(2, 2, 14, 2, MAT.wood[1]); s.r(0, 3, 16, 24, [20, 40, 66], 2); s.r(0, 6, 0, 21, [96, 150, 190]); s.r(2, 6, 2, 11, [96, 150, 190]); s.r(13, 5, 16, 22, [14, 28, 50]); }, false);
    const PURSE = ['blood', 'gold', 'moss', 'abyss'].map((m) => [shape(8, 6, (s) => { s.r(0, 0, 7, 5, 1, 1); s.r(0, 2, 7, 2, 2); s.r(3, 2, 4, 3, MAT.gold[3]); }), MAT[m]]);
    const CASH = shape(13, 3, (s) => { s.r(0, 0, 12, 2, [150, 190, 130]); s.r(0, 0, 12, 0, [206, 230, 180]); s.r(5, 0, 7, 2, CREAM); s.r(11, 1, 12, 2, [104, 142, 92]); }, false);
    const BOARD = shape(57, 35, (s) => { s.r(0, 0, 56, 34); s.r(2, 2, 54, 32, [10, 20, 16]); });
    const PLATE = shape(47, 9, (s) => { s.r(0, 0, 46, 8); });

    // ---------- acting ----------
    let t = 0, D = null, n = 4, cashN = 6, off = false, talk = 0, act = '', actT = 9, flash = null, flashT = 0, smoke = [], bills = [], puffAt = 4, blow = 0, hop = 9;
    const events = {
      buy() { act = 'slam'; actT = 0; hop = 0; flash = WALL.turquoise; flashT = .7; }, sell() { act = 'slam'; actT = 0; hop = 0; flash = WALL.orange; flashT = .7; for (let i = 0; i < (reduced ? 3 : 16); i++) bills.push({ x: 70 + Math.random() * 14, y: 60, vx: (Math.random() - .6) * 34, vy: -40 - Math.random() * 34, l: 0 }); },
      cap() { off = true; }, off() { off = true; }, on() { off = false; }, sit() {}, say(s) { talk = Math.min(4.5, .8 + s.length * .05); }
    };
    function scene() {
      const f = Math.floor(t * 8), closed = D && D.status === 'closed', idle = off || (D && D.status === 'paused'), bob = Math.floor(t * 1.6) % 2, slam = act === 'slam' && actT < .8;
      wall = flashT > 0 && Math.floor(flashT * 10) % 2 ? flash : closed ? WALL.black : WALL.purple; buf.fill(pack(wall));
      // the board
      stamp(BOARD, 64, 5, MAT.wood); if (D && D.price) {
        const m = D.price.usd * 965e6, up = (D.price.change_24h || 0) >= 0, tag = m >= 1e6 ? '$' + (m / 1e6).toFixed(2) + 'M' : '$' + Math.round(m / 1e3) + 'K';
        write('$SB', 68, 9, AMBER); write(tag, 118 - tag.length * 4, 9, CREAM); const ax = 118 - tag.length * 4 - 5; for (let q = 0; q < 3; q++) for (let x = -q; x <= q; x++) px(ax - 2 + x, up ? 10 + q : 12 - q, up ? GREEN : RED);
        const k = []; for (const [T, o, h, l, c] of D.candles) { const b = Math.floor(T / 3e5), z = k[k.length - 1]; if (z && z.b === b) { z.h = Math.max(z.h, h); z.l = Math.min(z.l, l); z.c = c; } else k.push({ b, o, h, l, c }); }
        const v = k.slice(-17); let hi = Math.max(...v.map((c) => c.h), D.ask ? D.ask.usd : 0), lo = Math.min(...v.map((c) => c.l), D.bid ? D.bid.usd : Infinity); if (hi <= lo) hi = lo * 1.01;
        const Y = (p) => Math.round(35 - (p - lo) / (hi - lo) * 17);
        for (const [q, c] of [[D.ask, RED], [D.bid, GREEN]]) if (q) for (let x = 68; x < 119; x += 3) px(x, Y(q.usd), c.map((z) => z * .7 | 0));
        v.forEach((c, i) => { const x = 119 - (v.length - i) * 3, col = c.c >= c.o ? GREEN : RED, a = Y(Math.max(c.o, c.c)), b = Y(Math.min(c.o, c.c)); for (let y = Y(c.h); y <= Y(c.l); y++) px(x, y, col.map((z) => z * .6 | 0)); box(x, a, x + 1, Math.max(a, b), col); });
      } else write('ZZZ', 86, 20, CREAM);
      if (closed) { box(76, 16, 107, 26, MAT.blood[0]); write('CLOSED', 81, 19, CREAM); }
      // the cat
      stamp(TAIL[Math.floor(t * 1.5 + Math.sin(t)) & 3], 60, 38, FUR); stamp(catBody, 22, 45, MAT.vest);
      const blink = f % 31 < 2, eyes = idle || closed || blink ? 'shut' : slam || talk > 0 || f % 160 < 110 ? 'wide' : 'sly', mouth = blow > 0 ? 'blow' : talk > 0 && f % 3 ? 'talk' : slam ? 'grin' : 'line', look = eyes === 'shut' ? 0 : talk > 0 || slam ? 0 : [0, 0, 1, 1, 0, -1][Math.floor(t / 2.5) % 6], hy = 18 + bob + (idle || closed ? 2 : 0) - (slam && actT < .25 ? 2 : 0);
      stamp(head(eyes, mouth, look, f % 53 < 2), 22, hy, FUR); stamp(VISOR, 24, hy + 11, FUR);
      // the cigar and its smoke
      const cx = 50, cy = hy + 26, glow = Math.floor(t * 3) % 3; for (let q = 0; q < 12; q++) { const y = cy + Math.floor(q / 5); px(cx + q, y - 1, INK); px(cx + q, y, q === 3 || q === 4 ? MAT.gold[2] : [150, 84, 44]); px(cx + q, y + 1, q === 3 || q === 4 ? MAT.gold[1] : [92, 46, 24]); px(cx + q, y + 2, INK); }
      const c2 = idle || closed ? [120, 60, 40] : glow ? EMBER : AMBER; box(cx + 12, cy + 2, cx + 13, cy + 3, c2); for (const [a, b] of [[12, 1], [13, 1], [14, 2], [14, 3], [12, 4], [13, 4]]) px(cx + a, cy + b, INK);
      for (const s of smoke) { const a = s.l / s.m, r = s.r + a * 1.8; for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) if (x * x + y * y <= r * r && (a < .45 || (Math.round(s.x + x) + Math.round(s.y + y)) % 2 === 0)) px(s.x + x, s.y + y, a < .3 ? [214, 204, 226] : [160, 140, 200]); }
      // the desk
      const w0 = ox - 1, w1 = ox + W; box(w0, 69, w1, 69, INK); box(w0, 70, w1, 70, MAT.wood[3]); box(w0, 71, w1, 79, MAT.wood[2]); box(24, 72, 128, 78, [30, 92, 62]); box(24, 72, 128, 72, [22, 66, 46]); box(w0, 80, w1, 81, INK); box(w0, 82, w1, oy + H, MAT.wood[0]);
      for (let x = Math.floor(w0 / 28) * 28; x < w1; x += 28) { box(x + 3, 86, x + 24, 86, MAT.wood[2]); box(x + 3, 86, x + 3, 112, MAT.wood[2]); box(x + 24, 87, x + 24, 112, INK); box(x + 4, 112, x + 24, 112, INK); for (let y = 87; y < 112; y++) for (let i = x + 4; i < x + 24; i++) if (y > 104 || (y > 94 && (i + y) % 2 === 0)) px(i, y, MAT.wood[1]); }
      // his screen, the mushroom lamp, the jar, the cash
      stamp(SCREEN, 0, 50, MAT.metal); const s1 = MAT.metal; if (!idle && !closed) for (let y = 54; y < 66; y++) if ((y + f) % 5) px(24, y, GREEN); else px(24, y, s1[1]);
      stamp(LAMP[Math.floor(t * 2) % 2], 83, 46, MAT.blood);
      stamp(JAR, 109, 46, MAT.abyss); const jy = [0, -1, -2, -1][Math.floor(t * 2) % 4]; for (let y = 0; y < 5; y++) for (let x = 0; x < 9; x++) if (!(y === 0 && (x < 2 || x > 6))) px(113 + x, 57 + jy + y, y === 0 ? PALE : y === 4 ? [44, 140, 140] : CYAN); px(115, 59 + jy, INK); px(119, 59 + jy, INK); for (let i = 0; i < 4; i++) for (let y = 0; y < 4; y++) px(113 + i * 2 + ((y + f + i) % 4 < 2 ? 1 : 0), 62 + jy + y, i % 2 ? CYAN : [44, 140, 140]);
      px(114 + f % 3 * 2, 54 - f % 8 / 3, PALE);
      for (let i = 0; i < Math.min(cashN, 5); i++) stamp(CASH, 69 + (i % 2), 66 - i * 3, MAT.moss);
      // keys and paws
      box(34, 70, 59, 77, INK); box(35, 71, 58, 76, MAT.bone[1]); for (let y = 71; y < 76; y += 2) for (let x = 35 + y % 4 / 2; x < 58; x += 2) px(x, y, (x * 7 + y * 3 + f) % 23 === 0 && !idle && !closed ? CYAN : MAT.bone[2]);
      const type = !idle && !closed && !slam && Math.sin(t * .5) > -.5, a = type && f % 4 < 2 ? 1 : 0, b = type && f % 4 > 1 ? 1 : 0;
      stamp(PAW, 27, 66 - a, FUR); stamp(PAW, 55, slam ? (actT < .3 ? 52 : 68) : 66 - b, FUR);
      if (slam && actT >= .3 && actT < .55) for (const [x, y] of [[52, 66], [50, 63], [68, 66], [70, 63], [60, 62]]) box(x, y, x + 1, y, AMBER);
      for (let i = 0; i < n; i++) { const q = D && D.wallets[i] && !D.wallets[i].last ? 0 : hop - i * .08, up = q > 0 && q < .35 ? Math.round(Math.sin(q / .35 * Math.PI) * 5) : 0, [s, m] = PURSE[i % 4]; stamp(s, 71 + (n > 5 ? i * 7 : i * 10), 72 - up, m); }
      stamp(PLATE, 23, 85, MAT.gold); write('SHRINCSCAT', 27, 87, MAT.gold[1].map((z) => z * .4 | 0));
      for (const z of bills) { const flip = Math.floor(z.l * 9 + z.x) % 3; box(Math.round(z.x), Math.round(z.y), Math.round(z.x) + 4, Math.round(z.y) + (flip ? 2 : 0), [150, 190, 130]); if (flip) { px(z.x + 2, z.y + 1, CREAM); px(z.x, z.y, [206, 230, 180]); } }
      if (idle) { const q = Math.floor(t * 1.2) % 3; for (let i = 0; i <= q; i++) write('Z', 38 + i * 6, 20 - i * 6, CREAM); }
    }

    // ---------- pixels to characters: a pair on a tinted tile, the backdrop left plain ----------
    const RAMP = '.:-=+*%#@', tiles = new Map(), lum = (r, q, b) => .3 * r + .59 * q + .11 * b;
    function tile(c, back) {
      const key = back ? -c - 1 : c; let e = tiles.get(key); if (e) return e; if (tiles.size > 900) tiles.clear();
      e = document.createElement('canvas'); e.width = e.height = cell; const q = e.getContext('2d'), r = c >> 16, gg = c >> 8 & 255, b = c & 255, l = lum(r, gg, b), rgb = (a, z) => `rgb(${[r, gg, b].map((v) => Math.min(255, v * a + z) | 0)})`;
      if (back || !ascii) { q.fillStyle = rgb(1, 0); q.fillRect(0, 0, cell, cell); }
      else {
        q.fillStyle = l > 16 ? rgb(.55, 0) : rgb(1, 0); q.fillRect(0, 0, cell, cell); const ch = RAMP[Math.min(8, Math.round(l / 235 * 8))], two = cell >= 13;
        q.fillStyle = l > 16 ? rgb(1.3, 26) : 'rgb(52,46,48)'; q.font = `700 ${two ? cell * .86 : cell * 1.12}px ui-monospace,SFMono-Regular,Menlo,Consolas,"DejaVu Sans Mono",monospace`; q.textAlign = 'center'; q.textBaseline = 'middle';
        if (two) { q.fillText(ch, cell * .26, cell * .54); q.fillText(ch, cell * .75, cell * .54); } else q.fillText(ch, cell / 2, cell * .54);
      }
      tiles.set(key, e); return e;
    }
    function show() { const back = pack(wall); for (let i = 0; i < buf.length; i++) { const c = buf[i], k = c === back ? -c - 1 : c; if (was[i] === k) continue; was[i] = k; g.drawImage(tile(c, c === back), i % W * cell, (i / W | 0) * cell); } }

    // ---------- cameras: [middle x, middle y, rows, fewest columns] ----------
    const shots = { Room: [63, 49, 94, 124], Face: [48, 38, 46, 46], Board: [92, 23, 42, 62], Desk: [66, 70, 40, 60], Lamp: [104, 58, 34, 50], Cigar: [58, 42, 28, 32] }, order = ['Room', 'Face', 'Room', 'Desk', 'Room', 'Board', 'Cigar', 'Room', 'Lamp'];
    let mode = 'Auto', shot = 'Room', autoT = 0, autoI = 0;
    function aim() {
      const d = Math.min(devicePixelRatio || 1, 2), w = Math.round(el.clientWidth * d), h = Math.round(el.clientHeight * d); if (!w || !h) return; const [mx, my, rows, least] = shots[shot];
      cell = Math.max(4, Math.min(Math.floor(h / rows), Math.floor(w / (shot === 'Room' && w < h * 1.05 ? 80 : least)))); W = Math.ceil(w / cell); H = Math.ceil(h / cell); if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      const x = shot === 'Room' && W < 104 ? 56 : mx; ox = Math.round(x - W / 2); oy = Math.round(my - H / 2); if (shot === 'Room') oy = Math.min(oy, 1) + (H > 104 ? Math.round((H - 104) / 6) : 0);
      buf = new Int32Array(W * H); was = new Int32Array(W * H).fill(0x7fffffff); tiles.clear(); g.imageSmoothingEnabled = false; scene(); show();
    }
    let left = 0;
    function frame(dt) {
      dt = Math.max(0, dt);
      t += dt; actT += dt; hop += dt; flashT = Math.max(0, flashT - dt); talk = Math.max(0, talk - dt); blow = Math.max(0, blow - dt);
      if (mode === 'Auto' && !reduced && (autoT += dt) > 9) { autoT = 0; autoI = (autoI + 1) % order.length; if (order[autoI] !== shot) { shot = order[autoI]; aim(); } }
      const rest = off || (D && D.status !== 'open'), hy = 44 + Math.floor(t * 1.6) % 2;
      if (!rest) { if (Math.random() < dt * (reduced ? .5 : 1.5)) smoke.push({ x: 65, y: hy - 1, vx: 2.5, vy: -4.5, l: 0, m: 2.4, r: .4 }); if ((puffAt -= dt) < 0) { puffAt = 8 + Math.random() * 7; blow = 1.1; } if (blow > .1 && Math.random() < dt * 16) smoke.push({ x: 66, y: hy + 1, vx: 12 + Math.random() * 7, vy: -1.5 - Math.random() * 2, l: 0, m: 2.2, r: .8 }); }
      for (const s of smoke) { s.l += dt; s.x += (s.vx + Math.sin(t * 1.4 + s.y * .2) * 3) * dt; s.y += s.vy * dt; } smoke = smoke.filter((s) => s.l < s.m).slice(-60);
      for (const b of bills) { b.l += dt; b.vy += 70 * dt; b.vy = Math.min(b.vy, 16); b.x += b.vx * dt; b.vx *= 1 - dt; b.y += b.vy * dt; } bills = bills.filter((b) => b.l < 6 && b.y < 130);
      if ((left -= dt) > 0) return; left = .1; scene(); show();   // ten frames a second, like the rest of the family
    }
    new ResizeObserver(aim).observe(el); aim();
    return { frame, setCam(m) { mode = m; shot = m === 'Auto' ? 'Room' : m; autoT = autoI = 0; aim(); }, event(k, s) { if (events[k]) events[k](s || ''); }, data(d) { D = d; off = d.status !== 'open'; n = d.wallets.length; cashN = Math.max(1, Math.round(d.money.sol / 1.6)); }, cams: ['Auto', ...Object.keys(shots)], ascii(on) { ascii = on; aim(); } };
  }
  window.Desk = { create };
})();
