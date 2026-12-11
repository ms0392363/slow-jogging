/**
 * Minimal Zero-Dependency ISO/IEC 18004 QR Code Generator (Byte Mode, EC Level L, Versions 1-14)
 * Generates crisp inline SVG completely offline so pairing tokens never leave the browser.
 */
(function (global) {
  'use strict';

  var SlowJog = (global.SlowJog = global.SlowJog || {});

  // [version, totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, alignCoords]
  var VERSION_SPECS = [
    null,
    [1, 26, 7, 1, 19, 0, 0, []],
    [2, 44, 10, 1, 34, 0, 0, [6, 18]],
    [3, 70, 15, 1, 55, 0, 0, [6, 22]],
    [4, 100, 20, 1, 80, 0, 0, [6, 26]],
    [5, 134, 26, 1, 108, 0, 0, [6, 30]],
    [6, 172, 18, 2, 68, 0, 0, [6, 34]],
    [7, 196, 20, 2, 78, 0, 0, [6, 22, 38]],
    [8, 242, 24, 2, 97, 0, 0, [6, 24, 42]],
    [9, 292, 30, 2, 116, 0, 0, [6, 26, 46]],
    [10, 346, 18, 2, 68, 2, 69, [6, 28, 50]],
    [11, 404, 20, 4, 81, 0, 0, [6, 30, 54]],
    [12, 466, 24, 2, 92, 2, 93, [6, 32, 58]],
    [13, 532, 26, 4, 107, 0, 0, [6, 34, 62]],
    [14, 581, 30, 3, 115, 1, 116, [6, 26, 46, 66]]
  ];

  // GF(256) with primitive polynomial 0x11D
  var GF_EXP = new Array(512);
  var GF_LOG = new Array(256);
  (function initGalois() {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j++) {
      GF_EXP[j] = GF_EXP[j - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    var poly = [1];
    for (var i = 0; i < degree; i++) {
      var next = new Array(poly.length + 1);
      for (var k = 0; k < next.length; k++) next[k] = 0;
      var root = GF_EXP[i];
      for (var j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], root);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(dataBytes, ecLen) {
    var gen = rsGeneratorPoly(ecLen);
    var rem = new Array(ecLen);
    for (var i = 0; i < ecLen; i++) rem[i] = 0;
    for (var b = 0; b < dataBytes.length; b++) {
      var factor = dataBytes[b] ^ rem[0];
      rem.shift();
      rem.push(0);
      for (var j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
    return rem;
  }

  function utf8Bytes(str) {
    if (typeof TextEncoder === 'function') {
      return Array.prototype.slice.call(new TextEncoder().encode(String(str)));
    }
    var out = [];
    var s = unescape(encodeURIComponent(String(str)));
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    return out;
  }

  function pickVersion(byteLen) {
    for (var v = 1; v < VERSION_SPECS.length; v++) {
      var sp = VERSION_SPECS[v];
      var totalDataBytes = sp[3] * sp[4] + sp[5] * sp[6];
      var countBits = v >= 10 ? 16 : 8;
      var neededBits = 4 + countBits + byteLen * 8;
      if (neededBits <= totalDataBytes * 8) {
        return v;
      }
    }
    throw new Error('QR 資料過長');
  }

  function buildCodewords(bytes, version) {
    var sp = VERSION_SPECS[version];
    var ecLen = sp[2];
    var g1Blocks = sp[3], g1Data = sp[4];
    var g2Blocks = sp[5], g2Data = sp[6];
    var totalDataBytes = g1Blocks * g1Data + g2Blocks * g2Data;

    var bits = [];
    function pushBits(val, len) {
      for (var i = len - 1; i >= 0; i--) {
        bits.push((val >>> i) & 1);
      }
    }

    // Byte mode indicator (0100)
    pushBits(4, 4);
    pushBits(bytes.length, version >= 10 ? 16 : 8);
    for (var i = 0; i < bytes.length; i++) {
      pushBits(bytes[i], 8);
    }

    var capacityBits = totalDataBytes * 8;
    var termLen = Math.min(4, capacityBits - bits.length);
    for (var t = 0; t < termLen; t++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    var dataCodewords = [];
    for (var b = 0; b < bits.length; b += 8) {
      var byteVal = 0;
      for (var k = 0; k < 8; k++) byteVal = (byteVal << 1) | bits[b + k];
      dataCodewords.push(byteVal);
    }

    var pad = [0xec, 0x11];
    var padIdx = 0;
    while (dataCodewords.length < totalDataBytes) {
      dataCodewords.push(pad[padIdx]);
      padIdx ^= 1;
    }

    // Split into RS blocks
    var dataBlocks = [];
    var ecBlocks = [];
    var offset = 0;
    for (var b1 = 0; b1 < g1Blocks; b1++) {
      var slice1 = dataCodewords.slice(offset, offset + g1Data);
      offset += g1Data;
      dataBlocks.push(slice1);
      ecBlocks.push(rsRemainder(slice1, ecLen));
    }
    for (var b2 = 0; b2 < g2Blocks; b2++) {
      var slice2 = dataCodewords.slice(offset, offset + g2Data);
      offset += g2Data;
      dataBlocks.push(slice2);
      ecBlocks.push(rsRemainder(slice2, ecLen));
    }

    // Interleave data codewords, then EC codewords
    var interleaved = [];
    var maxDataLen = Math.max(g1Data, g2Data);
    for (var col = 0; col < maxDataLen; col++) {
      for (var r = 0; r < dataBlocks.length; r++) {
        if (col < dataBlocks[r].length) interleaved.push(dataBlocks[r][col]);
      }
    }
    for (var eCol = 0; eCol < ecLen; eCol++) {
      for (var r2 = 0; r2 < ecBlocks.length; r2++) {
        interleaved.push(ecBlocks[r2][eCol]);
      }
    }

    return interleaved;
  }

  function computeFormatBits(mask) {
    // EC Level L = 01 (2 bits), mask = 3 bits
    var data = (1 << 3) | (mask & 7);
    var rem = data;
    for (var i = 0; i < 10; i++) {
      rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function computeVersionBits(version) {
    var rem = version;
    for (var i = 0; i < 12; i++) {
      rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    }
    return (version << 12) | rem;
  }

  function createMatrix(size) {
    var m = new Array(size);
    for (var y = 0; y < size; y++) {
      m[y] = new Array(size);
      for (var x = 0; x < size; x++) m[y][x] = false;
    }
    return m;
  }

  function drawFunctionPatterns(version) {
    var size = version * 4 + 17;
    var modules = createMatrix(size);
    var isFunc = createMatrix(size);

    function setFunc(x, y, dark) {
      if (x < 0 || x >= size || y < 0 || y >= size) return;
      modules[y][x] = dark;
      isFunc[y][x] = true;
    }

    // Timing patterns
    for (var i = 0; i < size; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // Finder patterns + separators
    var finders = [
      [3, 3],
      [size - 4, 3],
      [3, size - 4]
    ];
    finders.forEach(function (f) {
      var cx = f[0], cy = f[1];
      for (var dy = -4; dy <= 4; dy++) {
        for (var dx = -4; dx <= 4; dx++) {
          var dist = Math.max(Math.abs(dx), Math.abs(dy));
          var x = cx + dx, y = cy + dy;
          if (x >= 0 && x < size && y >= 0 && y < size) {
            setFunc(x, y, dist !== 2 && dist !== 4);
          }
        }
      }
    });

    // Alignment patterns
    var coords = VERSION_SPECS[version][7];
    for (var a = 0; a < coords.length; a++) {
      for (var b = 0; b < coords.length; b++) {
        var ax = coords[a], ay = coords[b];
        if ((a === 0 && b === 0) || (a === 0 && b === coords.length - 1) || (a === coords.length - 1 && b === 0)) {
          continue;
        }
        for (var ady = -2; ady <= 2; ady++) {
          for (var adx = -2; adx <= 2; adx++) {
            setFunc(ax + adx, ay + ady, Math.max(Math.abs(adx), Math.abs(ady)) !== 1);
          }
        }
      }
    }

    // Reserve format info & dark module
    for (var fi = 0; fi <= 8; fi++) {
      if (fi !== 6) {
        setFunc(8, fi, false);
        setFunc(fi, 8, false);
      }
    }
    for (var fi2 = size - 8; fi2 < size; fi2++) {
      setFunc(8, fi2, false);
      setFunc(fi2, 8, false);
    }
    setFunc(8, size - 8, true);

    // Version info (V7+)
    if (version >= 7) {
      var vBits = computeVersionBits(version);
      for (var vi = 0; vi < 18; vi++) {
        var bit = ((vBits >>> vi) & 1) !== 0;
        var aPos = size - 11 + (vi % 3);
        var bPos = Math.floor(vi / 3);
        setFunc(aPos, bPos, bit);
        setFunc(bPos, aPos, bit);
      }
    }

    return { size: size, modules: modules, isFunc: isFunc };
  }

  function applyFormatBits(modules, size, mask) {
    var bits = computeFormatBits(mask);
    // Copy 1: around top-left finder (bit 0 at (col=8,row=0) ... bit 14 at (col=0,row=8))
    for (var i = 0; i <= 5; i++) modules[i][8] = ((bits >>> i) & 1) !== 0;
    modules[7][8] = ((bits >>> 6) & 1) !== 0;
    modules[8][8] = ((bits >>> 7) & 1) !== 0;
    modules[8][7] = ((bits >>> 8) & 1) !== 0;
    for (var j = 9; j < 15; j++) modules[8][14 - j] = ((bits >>> j) & 1) !== 0;

    // Copy 2: top-right horizontal (bits 0..7) & bottom-left vertical (bits 8..14)
    for (var k = 0; k < 8; k++) modules[8][size - 1 - k] = ((bits >>> k) & 1) !== 0;
    for (var m = 8; m < 15; m++) modules[size - 15 + m][8] = ((bits >>> m) & 1) !== 0;
    modules[size - 8][8] = true;
  }

  function placeData(modules, isFunc, size, codewords) {
    var bitIdx = 0;
    var totalBits = codewords.length * 8;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        var upward = ((right + 1) & 2) === 0;
        var y = upward ? size - 1 - vert : vert;
        for (var j = 0; j < 2; j++) {
          var x = right - j;
          if (!isFunc[y][x]) {
            var dark = false;
            if (bitIdx < totalBits) {
              dark = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
              bitIdx++;
            }
            modules[y][x] = dark;
          }
        }
      }
    }
  }

  function maskBit(mask, x, y) {
    switch (mask) {
      case 0: return (x + y) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (x + y) % 3 === 0;
      case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
      case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
      case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
      case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function applyMask(baseModules, isFunc, size, mask) {
    var m = createMatrix(size);
    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        m[y][x] = isFunc[y][x] ? baseModules[y][x] : (baseModules[y][x] !== maskBit(mask, x, y));
      }
    }
    applyFormatBits(m, size, mask);
    return m;
  }

  function penaltyScore(m, size) {
    var score = 0;
    // Rule 1: runs of 5+ same color in rows and cols
    for (var y = 0; y < size; y++) {
      var runColor = m[y][0], runLen = 1;
      for (var x = 1; x < size; x++) {
        if (m[y][x] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) score += 3 + (runLen - 5);
          runColor = m[y][x];
          runLen = 1;
        }
      }
      if (runLen >= 5) score += 3 + (runLen - 5);
    }
    for (var x2 = 0; x2 < size; x2++) {
      var cColor = m[0][x2], cLen = 1;
      for (var y2 = 1; y2 < size; y2++) {
        if (m[y2][x2] === cColor) {
          cLen++;
        } else {
          if (cLen >= 5) score += 3 + (cLen - 5);
          cColor = m[y2][x2];
          cLen = 1;
        }
      }
      if (cLen >= 5) score += 3 + (cLen - 5);
    }
    // Rule 2: 2x2 blocks
    for (var y3 = 0; y3 < size - 1; y3++) {
      for (var x3 = 0; x3 < size - 1; x3++) {
        var c = m[y3][x3];
        if (c === m[y3][x3 + 1] && c === m[y3 + 1][x3] && c === m[y3 + 1][x3 + 1]) {
          score += 3;
        }
      }
    }
    // Rule 4: dark/light balance
    var dark = 0;
    for (var y4 = 0; y4 < size; y4++) {
      for (var x4 = 0; x4 < size; x4++) {
        if (m[y4][x4]) dark++;
      }
    }
    var k = Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size));
    score += k * 10;
    return score;
  }

  function encodeMatrix(text) {
    var bytes = utf8Bytes(text);
    var version = pickVersion(bytes.length);
    var codewords = buildCodewords(bytes, version);
    var grid = drawFunctionPatterns(version);
    placeData(grid.modules, grid.isFunc, grid.size, codewords);

    var bestMask = 0;
    var bestMatrix = null;
    var bestScore = Infinity;
    for (var mask = 0; mask < 8; mask++) {
      var candidate = applyMask(grid.modules, grid.isFunc, grid.size, mask);
      var sc = penaltyScore(candidate, grid.size);
      if (sc < bestScore) {
        bestScore = sc;
        bestMask = mask;
        bestMatrix = candidate;
      }
    }
    return { size: grid.size, version: version, mask: bestMask, modules: bestMatrix };
  }

  function renderSvg(text, options) {
    var opts = options || {};
    var quiet = opts.quietZone != null ? opts.quietZone : 4;
    var fg = opts.fg || '#432E3B';
    var bg = opts.bg || '#FFFFFF';
    var qr = encodeMatrix(text);
    var total = qr.size + quiet * 2;
    var paths = [];
    for (var y = 0; y < qr.size; y++) {
      for (var x = 0; x < qr.size; x++) {
        if (qr.modules[y][x]) {
          paths.push('M' + (x + quiet) + ',' + (y + quiet) + 'h1v1h-1z');
        }
      }
    }
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      total +
      ' ' +
      total +
      '" shape-rendering="crispEdges" role="img" aria-label="手機一鍵配對 QR Code">' +
      '<rect width="100%" height="100%" fill="' +
      bg +
      '" rx="2"/>' +
      '<path d="' +
      paths.join('') +
      '" fill="' +
      fg +
      '"/>' +
      '</svg>'
    );
  }

  SlowJog.QR = {
    encodeMatrix: encodeMatrix,
    renderSvg: renderSvg
  };
})(window);
