/**
 * SVG Converter Module
 * Transforms PDF operator lists (from pdf.js) into SVG elements.
 */
(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Utility helpers
  // ---------------------------------------------------------------------------

  /**
   * Convert CMYK (0-1 each) to RGB (0-255 each).
   */
  function cmykToRgb(c, m, y, k) {
    var r = Math.round(255 * (1 - c) * (1 - k));
    var g = Math.round(255 * (1 - m) * (1 - k));
    var b = Math.round(255 * (1 - y) * (1 - k));
    return { r: r, g: g, b: b };
  }

  /**
   * Format an {r,g,b} object (0-255) as a CSS hex color string.
   */
  function rgbToHex(r, g, b) {
    function hex(n) {
      var h = Math.max(0, Math.min(255, Math.round(n))).toString(16);
      return h.length < 2 ? '0' + h : h;
    }
    return '#' + hex(r) + hex(g) + hex(b);
  }

  /**
   * Multiply two 6-element affine matrices [a,b,c,d,e,f].
   * Interpretation:  | a c e |
   *                  | b d f |
   *                  | 0 0 1 |
   */
  function multiplyMatrix(a, b) {
    return [
      a[0] * b[0] + a[2] * b[1],
      a[1] * b[0] + a[3] * b[1],
      a[0] * b[2] + a[2] * b[3],
      a[1] * b[2] + a[3] * b[3],
      a[0] * b[4] + a[2] * b[5] + a[4],
      a[1] * b[4] + a[3] * b[5] + a[5]
    ];
  }

  /**
   * Return a CSS matrix() string for a 6-element affine transform.
   */
  function matrixToCSS(m) {
    return 'matrix(' + m[0] + ',' + m[1] + ',' + m[2] + ',' + m[3] + ',' + m[4] + ',' + m[5] + ')';
  }

  /**
   * Escape a string for safe inclusion in XML/SVG attributes.
   */
  function escapeXml(str) {
    if (!str) return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  /**
   * Round a number to a reasonable precision for SVG output.
   */
  function r(n) {
    return Math.round(n * 1000) / 1000;
  }

  /**
   * Normalize color arguments from pdf.js.
   * pdf.js may pass color values as:
   *   - Individual numbers: args = [r, g, b] or [c, m, y, k]
   *   - A single TypedArray: args = [Float32Array([r, g, b])]
   * Returns a plain array of numbers.
   */
  function normalizeColorArgs(args) {
    if (!args || args.length === 0) return [];
    // If first arg is a TypedArray or array-like with numeric indexed values
    var first = args[0];
    if (first !== null && typeof first === 'object' && typeof first.length === 'number' && first.length > 0) {
      // It's a TypedArray or Array — extract its values
      var result = [];
      for (var i = 0; i < first.length; i++) {
        result.push(first[i]);
      }
      return result;
    }
    // Already individual numbers
    return Array.prototype.slice.call(args);
  }

  /**
   * Convert RGB values to 0-255 range, auto-detecting whether input is 0-1 or 0-255.
   * pdf.js may pass colors as Float32Array (0-1) or Uint8Array (0-255).
   */
  function toRgb255(r, g, b) {
    if (r > 1 || g > 1 || b > 1) {
      // Already in 0-255 range
      return { r: r, g: g, b: b };
    }
    // 0-1 range — scale to 0-255
    return { r: r * 255, g: g * 255, b: b * 255 };
  }

  /**
   * Convert a gray value to 0-255, auto-detecting range.
   */
  function toGray255(v) {
    if (v > 1) return v;
    return v * 255;
  }

  // ---------------------------------------------------------------------------
  // Default graphics state
  // ---------------------------------------------------------------------------

  function defaultState() {
    return {
      fillColor: '#000000',
      strokeColor: '#000000',
      lineWidth: 1,
      lineCap: 0,
      lineJoin: 0,
      miterLimit: 10,
      dashArray: [],
      dashOffset: 0,
      opacity: 1,
      fillOpacity: 1,
      strokeOpacity: 1,
      transform: [1, 0, 0, 1, 0, 0],
      clipPath: null,
      fontSize: 12,
      fontFamily: 'sans-serif',
      textMatrix: [1, 0, 0, 1, 0, 0],
      textLineMatrix: [1, 0, 0, 1, 0, 0],
      leading: 0
    };
  }

  function cloneState(s) {
    return {
      fillColor: s.fillColor,
      strokeColor: s.strokeColor,
      lineWidth: s.lineWidth,
      lineCap: s.lineCap,
      lineJoin: s.lineJoin,
      miterLimit: s.miterLimit,
      dashArray: s.dashArray.slice(),
      dashOffset: s.dashOffset,
      opacity: s.opacity,
      fillOpacity: s.fillOpacity,
      strokeOpacity: s.strokeOpacity,
      transform: s.transform.slice(),
      clipPath: s.clipPath,
      fontSize: s.fontSize,
      fontFamily: s.fontFamily,
      textMatrix: s.textMatrix.slice(),
      textLineMatrix: s.textLineMatrix.slice(),
      leading: s.leading
    };
  }

  // ---------------------------------------------------------------------------
  // SVG line-cap / line-join mapping
  // ---------------------------------------------------------------------------

  var LINE_CAP_MAP = { 0: 'butt', 1: 'round', 2: 'square' };
  var LINE_JOIN_MAP = { 0: 'miter', 1: 'round', 2: 'bevel' };

  // ---------------------------------------------------------------------------
  // Build an OPS lookup table mapping numeric op ids to handler names.
  // pdf.js exposes pdfjsLib.OPS as an object like { moveTo: 34, ... }.
  // We build a reverse map: numericId -> handlerName.
  // ---------------------------------------------------------------------------

  function buildOpsMap() {
    if (typeof pdfjsLib === 'undefined' || !pdfjsLib.OPS) {
      return {};
    }
    var map = {};
    var OPS = pdfjsLib.OPS;
    for (var name in OPS) {
      if (OPS.hasOwnProperty(name)) {
        map[OPS[name]] = name;
      }
    }
    return map;
  }

  // ---------------------------------------------------------------------------
  // Core converter for a single page
  // ---------------------------------------------------------------------------

  function convertPage(pageData, pageIndex, logs) {
    var width = pageData.width;
    var height = pageData.height;
    var operatorList = pageData.operators;

    if (!operatorList || !operatorList.fnArray || !operatorList.argsArray) {
      logs.push({ level: 'error', message: 'ページのオペレータリストが不正です', details: null, page: pageIndex + 1 });
      return buildEmptySvg(width, height);
    }

    var fnArray = operatorList.fnArray;
    var argsArray = operatorList.argsArray;

    var opsMap = buildOpsMap();

    // Graphics state
    var state = defaultState();
    var stateStack = [];

    // Current path data string
    var currentPath = '';

    // SVG element accumulation
    var elements = [];     // finished SVG element strings (paths, inside flipped group)
    var textElements = []; // text SVG elements (outside flipped group, manually coord-converted)
    var defs = [];         // <defs> content (clip paths, etc.)
    var clipIdCounter = 0;
    var activeClipId = null;  // currently applied clip-path id

    // Track open <g> elements for save/restore nesting
    var groupStack = [];   // stack of {clipId} to track clip state

    // Pending clip: set by clip/eoClip operators, applied on next paint operator
    var pendingClip = null;  // null | 'nonzero' | 'evenodd'
    var pendingClipPath = '';

    // Text state
    var inTextBlock = false;

    // Helper: log a message (collected in logs array, app.js will forward to Logger)
    function log(level, message, details) {
      var entry = { level: level, message: message, details: details || null, page: pageIndex + 1 };
      logs.push(entry);
    }

    // Helper: build stroke attributes string from current state
    function strokeAttrs() {
      var parts = [];
      parts.push('stroke="' + state.strokeColor + '"');
      parts.push('stroke-width="' + r(state.lineWidth) + '"');
      if (state.lineCap !== 0) {
        parts.push('stroke-linecap="' + (LINE_CAP_MAP[state.lineCap] || 'butt') + '"');
      }
      if (state.lineJoin !== 0) {
        parts.push('stroke-linejoin="' + (LINE_JOIN_MAP[state.lineJoin] || 'miter') + '"');
      }
      if (state.lineJoin === 0 && state.miterLimit !== 4) {
        parts.push('stroke-miterlimit="' + r(state.miterLimit) + '"');
      }
      if (state.dashArray.length > 0) {
        parts.push('stroke-dasharray="' + state.dashArray.map(r).join(' ') + '"');
        if (state.dashOffset !== 0) {
          parts.push('stroke-dashoffset="' + r(state.dashOffset) + '"');
        }
      }
      if (state.strokeOpacity < 1) {
        parts.push('stroke-opacity="' + r(state.strokeOpacity) + '"');
      }
      return parts.join(' ');
    }

    // Helper: build fill attributes string from current state
    function fillAttrs(fillRule) {
      var parts = [];
      parts.push('fill="' + state.fillColor + '"');
      if (fillRule === 'evenodd') {
        parts.push('fill-rule="evenodd"');
      }
      if (state.fillOpacity < 1) {
        parts.push('fill-opacity="' + r(state.fillOpacity) + '"');
      }
      return parts.join(' ');
    }

    // Y-flip matrix: converts PDF coords (Y-up) to SVG coords (Y-down)
    var flipMatrix = [1, 0, 0, -1, 0, height];

    // Helper: combine current CTM with Y-flip and return SVG transform attribute
    function transformAttr() {
      var combined = multiplyMatrix(flipMatrix, state.transform);
      // Skip identity matrix
      if (combined[0] === 1 && combined[1] === 0 && combined[2] === 0 && combined[3] === 1 &&
          combined[4] === 0 && combined[5] === 0) {
        return '';
      }
      return ' transform="' + matrixToCSS(combined) + '"';
    }

    // Helper: apply pending clip path and return clip-path attribute
    function applyClip() {
      if (activeClipId) {
        return ' clip-path="url(#' + activeClipId + ')"';
      }
      return '';
    }

    // Helper: resolve pending clip (called before paint operations)
    // Clip-path contents need the same Y-flip + CTM transform applied,
    // since elements are no longer inside a Y-flip group.
    function resolvePendingClip() {
      if (pendingClip !== null && pendingClipPath) {
        clipIdCounter++;
        var clipId = 'clip-p' + (pageIndex + 1) + '-' + clipIdCounter;
        var clipRule = pendingClip === 'evenodd' ? ' clip-rule="evenodd"' : '';
        var combined = multiplyMatrix(flipMatrix, state.transform);
        var clipTf = '';
        if (!(combined[0] === 1 && combined[1] === 0 && combined[2] === 0 && combined[3] === 1 &&
              combined[4] === 0 && combined[5] === 0)) {
          clipTf = ' transform="' + matrixToCSS(combined) + '"';
        }
        defs.push(
          '<clipPath id="' + clipId + '" clipPathUnits="userSpaceOnUse">' +
          '<path d="' + pendingClipPath + '"' + clipRule + clipTf + '/>' +
          '</clipPath>'
        );
        activeClipId = clipId;
      }
      pendingClip = null;
      pendingClipPath = '';
    }

    // Helper: emit a <path> element
    function emitPath(d, fill, stroke, fillRule) {
      if (!d) return;
      resolvePendingClip();
      var parts = ['<path d="' + d + '"'];
      if (fill) {
        parts.push(fillAttrs(fillRule));
      } else {
        parts.push('fill="none"');
      }
      if (stroke) {
        parts.push(strokeAttrs());
      } else {
        parts.push('stroke="none"');
      }
      var tf = transformAttr();
      if (tf) parts.push(tf.trim());
      var cp = applyClip();
      if (cp) parts.push(cp.trim());
      parts.push('/>');
      elements.push(parts.join(' '));
    }

    // -------------------------------------------------------------------------
    // constructPath sub-op codes for pdf.js v3+
    //
    // IMPORTANT: The sub-op codes inside constructPath are NOT the same as
    // pdfjsLib.OPS.* constants. pdf.js uses internal PathOPS codes:
    //   13 = moveTo, 14 = lineTo, 15 = curveTo (bezierCurveTo),
    //   16 = curveTo2, 17 = curveTo3, 18 = closePath, 19 = rectangle
    // -------------------------------------------------------------------------

    var PATH_OPS_MOVE_TO = 13;
    var PATH_OPS_LINE_TO = 14;
    var PATH_OPS_CURVE_TO = 15;
    var PATH_OPS_CURVE_TO2 = 16;
    var PATH_OPS_CURVE_TO3 = 17;
    var PATH_OPS_CLOSE_PATH = 18;
    var PATH_OPS_RECTANGLE = 19;

    // -------------------------------------------------------------------------
    // Diagnostic: count operators for debug logging
    // -------------------------------------------------------------------------
    var opCounts = {};
    var colorOpsLog = []; // capture first 20 color operations for debugging
    for (var di = 0; di < fnArray.length; di++) {
      var dName = opsMap[fnArray[di]] || ('unknown_' + fnArray[di]);
      opCounts[dName] = (opCounts[dName] || 0) + 1;
      // Capture color-related ops with args for debugging
      if (colorOpsLog.length < 30 && (
        dName.indexOf('Color') >= 0 || dName.indexOf('Fill') >= 0 ||
        dName.indexOf('Stroke') >= 0 || dName.indexOf('Gray') >= 0 ||
        dName === 'setGState'
      )) {
        var debugArgs = argsArray[di] || [];
        var argStr;
        try {
          // Convert TypedArrays to plain arrays for readable JSON output
          var safeArgs = [];
          for (var sai = 0; sai < debugArgs.length; sai++) {
            var a = debugArgs[sai];
            if (a && typeof a === 'object' && typeof a.length === 'number' && !(a instanceof Array)) {
              // TypedArray: show type name and values
              var typeName = a.constructor ? a.constructor.name : 'TypedArray';
              safeArgs.push(typeName + '[' + Array.from(a).join(',') + ']');
            } else {
              safeArgs.push(a);
            }
          }
          argStr = JSON.stringify(safeArgs).substring(0, 300);
        } catch (e) {
          argStr = '[complex]';
        }
        colorOpsLog.push(dName + '(' + argStr + ')');
      }
    }
    // Log operator summary
    var opSummary = Object.keys(opCounts).sort(function(a,b) { return opCounts[b] - opCounts[a]; })
      .map(function(k) { return k + ':' + opCounts[k]; }).join(', ');
    log('info', 'オペレータ統計', opSummary);
    if (colorOpsLog.length > 0) {
      log('info', '色関連オペレータ (最初の30件)', colorOpsLog.join('\n'));
    }

    // -------------------------------------------------------------------------
    // Process each operator
    // -------------------------------------------------------------------------

    for (var i = 0; i < fnArray.length; i++) {
      var fn = fnArray[i];
      var args = argsArray[i] || [];
      var opName = opsMap[fn] || null;

      // Identify the operator by its pdfjsLib.OPS name
      switch (opName) {

        // ----- Path construction -----
        case 'moveTo':
          currentPath += 'M' + r(args[0]) + ' ' + r(args[1]) + ' ';
          break;

        case 'lineTo':
          currentPath += 'L' + r(args[0]) + ' ' + r(args[1]) + ' ';
          break;

        case 'curveTo':
          currentPath += 'C' + r(args[0]) + ' ' + r(args[1]) + ' ' +
                         r(args[2]) + ' ' + r(args[3]) + ' ' +
                         r(args[4]) + ' ' + r(args[5]) + ' ';
          break;

        case 'curveTo2':
          // v operator: current point used as first control point
          currentPath += 'S' + r(args[0]) + ' ' + r(args[1]) + ' ' +
                         r(args[2]) + ' ' + r(args[3]) + ' ';
          break;

        case 'curveTo3':
          // y operator: last control point equals endpoint
          currentPath += 'Q' + r(args[0]) + ' ' + r(args[1]) + ' ' +
                         r(args[2]) + ' ' + r(args[3]) + ' ';
          break;

        case 'closePath':
          currentPath += 'Z ';
          break;

        case 'rectangle':
          var rx = r(args[0]);
          var ry = r(args[1]);
          var rw = r(args[2]);
          var rh = r(args[3]);
          currentPath += 'M' + rx + ' ' + ry + ' ' +
                         'L' + r(args[0] + args[2]) + ' ' + ry + ' ' +
                         'L' + r(args[0] + args[2]) + ' ' + r(args[1] + args[3]) + ' ' +
                         'L' + rx + ' ' + r(args[1] + args[3]) + ' ' +
                         'Z ';
          break;

        // ----- Path painting -----
        case 'stroke':
          emitPath(currentPath.trim(), false, true, null);
          currentPath = '';
          break;

        case 'fill':
          emitPath(currentPath.trim(), true, false, 'nonzero');
          currentPath = '';
          break;

        case 'eoFill':
          emitPath(currentPath.trim(), true, false, 'evenodd');
          currentPath = '';
          break;

        case 'fillStroke':
          emitPath(currentPath.trim(), true, true, 'nonzero');
          currentPath = '';
          break;

        case 'eoFillStroke':
          emitPath(currentPath.trim(), true, true, 'evenodd');
          currentPath = '';
          break;

        case 'endPath':
          // Discard current path (no paint), but handle pending clip
          if (pendingClip !== null) {
            pendingClipPath = currentPath.trim();
            resolvePendingClip();
          }
          currentPath = '';
          break;

        // ----- Clipping -----
        case 'clip':
          pendingClip = 'nonzero';
          pendingClipPath = currentPath.trim();
          break;

        case 'eoClip':
          pendingClip = 'evenodd';
          pendingClipPath = currentPath.trim();
          break;

        // ----- Graphics state -----
        case 'save':
          stateStack.push(cloneState(state));
          groupStack.push({ clipId: activeClipId });
          break;

        case 'restore':
          if (stateStack.length > 0) {
            state = stateStack.pop();
          }
          if (groupStack.length > 0) {
            var prevGroup = groupStack.pop();
            activeClipId = prevGroup.clipId;
          }
          break;

        case 'transform':
          if (args.length >= 6) {
            var newMatrix = [args[0], args[1], args[2], args[3], args[4], args[5]];
            state.transform = multiplyMatrix(state.transform, newMatrix);
          }
          break;

        case 'setLineWidth':
          state.lineWidth = args[0];
          break;

        case 'setLineCap':
          state.lineCap = args[0];
          break;

        case 'setLineJoin':
          state.lineJoin = args[0];
          break;

        case 'setMiterLimit':
          state.miterLimit = args[0];
          break;

        case 'setDash':
          if (args.length >= 2) {
            state.dashArray = Array.isArray(args[0]) ? args[0] : [];
            state.dashOffset = args[1] || 0;
          }
          break;

        // ----- Color -----
        case 'setFillRGBColor': {
          var frgbArgs = normalizeColorArgs(args);
          var frgb = toRgb255(frgbArgs[0], frgbArgs[1], frgbArgs[2]);
          state.fillColor = rgbToHex(frgb.r, frgb.g, frgb.b);
          break;
        }

        case 'setStrokeRGBColor': {
          var srgbArgs = normalizeColorArgs(args);
          var srgb2 = toRgb255(srgbArgs[0], srgbArgs[1], srgbArgs[2]);
          state.strokeColor = rgbToHex(srgb2.r, srgb2.g, srgb2.b);
          break;
        }

        case 'setFillGray': {
          var fgArgs = normalizeColorArgs(args);
          var gf = Math.round(toGray255(fgArgs[0]));
          state.fillColor = rgbToHex(gf, gf, gf);
          break;
        }

        case 'setStrokeGray': {
          var sgArgs = normalizeColorArgs(args);
          var gs = Math.round(toGray255(sgArgs[0]));
          state.strokeColor = rgbToHex(gs, gs, gs);
          break;
        }

        case 'setFillCMYKColor': {
          var fcmykArgs = normalizeColorArgs(args);
          if (fcmykArgs.length >= 4) {
            var frgb = cmykToRgb(fcmykArgs[0], fcmykArgs[1], fcmykArgs[2], fcmykArgs[3]);
            state.fillColor = rgbToHex(frgb.r, frgb.g, frgb.b);
          }
          break;
        }

        case 'setStrokeCMYKColor': {
          var scmykArgs = normalizeColorArgs(args);
          if (scmykArgs.length >= 4) {
            var srgb = cmykToRgb(scmykArgs[0], scmykArgs[1], scmykArgs[2], scmykArgs[3]);
            state.strokeColor = rgbToHex(srgb.r, srgb.g, srgb.b);
          }
          break;
        }

        case 'setFillColorSpace':
          break;

        case 'setStrokeColorSpace':
          break;

        case 'setFillColor': {
          var fcArgs = normalizeColorArgs(args);
          if (fcArgs.length >= 4) {
            var fc4 = cmykToRgb(fcArgs[0], fcArgs[1], fcArgs[2], fcArgs[3]);
            state.fillColor = rgbToHex(fc4.r, fc4.g, fc4.b);
          } else if (fcArgs.length >= 3) {
            var fc3 = toRgb255(fcArgs[0], fcArgs[1], fcArgs[2]);
            state.fillColor = rgbToHex(fc3.r, fc3.g, fc3.b);
          } else if (fcArgs.length >= 1) {
            var gfc = Math.round(toGray255(fcArgs[0]));
            state.fillColor = rgbToHex(gfc, gfc, gfc);
          }
          break;
        }

        case 'setStrokeColor': {
          var scArgs = normalizeColorArgs(args);
          if (scArgs.length >= 4) {
            var sc4 = cmykToRgb(scArgs[0], scArgs[1], scArgs[2], scArgs[3]);
            state.strokeColor = rgbToHex(sc4.r, sc4.g, sc4.b);
          } else if (scArgs.length >= 3) {
            var sc3 = toRgb255(scArgs[0], scArgs[1], scArgs[2]);
            state.strokeColor = rgbToHex(sc3.r, sc3.g, sc3.b);
          } else if (scArgs.length >= 1) {
            var gsc = Math.round(toGray255(scArgs[0]));
            state.strokeColor = rgbToHex(gsc, gsc, gsc);
          }
          break;
        }

        case 'setFillColorN': {
          var fcnArgs = normalizeColorArgs(args);
          if (fcnArgs.length >= 4) {
            var fcn4 = cmykToRgb(fcnArgs[0], fcnArgs[1], fcnArgs[2], fcnArgs[3]);
            state.fillColor = rgbToHex(fcn4.r, fcn4.g, fcn4.b);
          } else if (fcnArgs.length >= 3) {
            var fcn3 = toRgb255(fcnArgs[0], fcnArgs[1], fcnArgs[2]);
            state.fillColor = rgbToHex(fcn3.r, fcn3.g, fcn3.b);
          } else if (fcnArgs.length >= 1 && typeof fcnArgs[0] === 'number') {
            var gfcn = Math.round(toGray255(fcnArgs[0]));
            state.fillColor = rgbToHex(gfcn, gfcn, gfcn);
          }
          break;
        }

        case 'setStrokeColorN': {
          var scnArgs = normalizeColorArgs(args);
          if (scnArgs.length >= 4) {
            var scn4 = cmykToRgb(scnArgs[0], scnArgs[1], scnArgs[2], scnArgs[3]);
            state.strokeColor = rgbToHex(scn4.r, scn4.g, scn4.b);
          } else if (scnArgs.length >= 3) {
            var scn3 = toRgb255(scnArgs[0], scnArgs[1], scnArgs[2]);
            state.strokeColor = rgbToHex(scn3.r, scn3.g, scn3.b);
          } else if (scnArgs.length >= 1 && typeof scnArgs[0] === 'number') {
            var gscn = Math.round(toGray255(scnArgs[0]));
            state.strokeColor = rgbToHex(gscn, gscn, gscn);
          }
          break;
        }

        // ----- Opacity / ExtGState -----
        case 'setGState':
          // args[0] is an array of [key, value] pairs
          if (Array.isArray(args[0])) {
            for (var gi = 0; gi < args[0].length; gi++) {
              var pair = args[0][gi];
              if (!Array.isArray(pair) || pair.length < 2) continue;
              var gkey = pair[0];
              var gval = pair[1];
              switch (gkey) {
                case 'LW': state.lineWidth = gval; break;
                case 'LC': state.lineCap = gval; break;
                case 'LJ': state.lineJoin = gval; break;
                case 'ML': state.miterLimit = gval; break;
                case 'CA': state.strokeOpacity = gval; break;
                case 'ca': state.fillOpacity = gval; break;
                case 'BM':
                  if (gval !== 'Normal' && gval !== 'normal' && gval !== 'source-over') {
                    log('warning', '未対応のブレンドモード: ' + gval);
                  }
                  break;
                default:
                  // Silently ignore other GState keys
                  break;
              }
            }
          }
          break;

        // ----- Text -----
        case 'beginText':
          inTextBlock = true;
          state.textMatrix = [1, 0, 0, 1, 0, 0];
          state.textLineMatrix = [1, 0, 0, 1, 0, 0];
          break;

        case 'endText':
          inTextBlock = false;
          break;

        case 'setFont':
          if (args.length >= 2) {
            // args[0] is font name ref, args[1] is size
            state.fontSize = args[1];
            // Try to extract a usable font name
            var fontRef = args[0];
            if (typeof fontRef === 'string') {
              // Remove subset prefix like "ABCDEF+"
              var cleanName = fontRef.replace(/^[A-Z]{6}\+/, '');
              if (cleanName) {
                state.fontFamily = cleanName;
              }
            }
          }
          break;

        case 'setTextMatrix':
          if (args.length >= 6) {
            state.textMatrix = [args[0], args[1], args[2], args[3], args[4], args[5]];
            state.textLineMatrix = state.textMatrix.slice();
          }
          break;

        case 'moveText':
          if (args.length >= 2) {
            var tdMatrix = [1, 0, 0, 1, args[0], args[1]];
            state.textLineMatrix = multiplyMatrix(state.textLineMatrix, tdMatrix);
            state.textMatrix = state.textLineMatrix.slice();
          }
          break;

        case 'nextLine':
          var nlMatrix = [1, 0, 0, 1, 0, -state.leading];
          state.textLineMatrix = multiplyMatrix(state.textLineMatrix, nlMatrix);
          state.textMatrix = state.textLineMatrix.slice();
          break;

        case 'setLeading':
          if (args.length >= 1) {
            state.leading = args[0];
          }
          break;

        case 'showText':
          if (args.length >= 1 && args[0]) {
            emitTextRun(args[0]);
          }
          break;

        case 'showSpacedText':
          if (args.length >= 1 && Array.isArray(args[0])) {
            emitSpacedText(args[0]);
          }
          break;

        case 'nextLineShowText':
          // T* then Tj
          var nlMatrix2 = [1, 0, 0, 1, 0, -state.leading];
          state.textLineMatrix = multiplyMatrix(state.textLineMatrix, nlMatrix2);
          state.textMatrix = state.textLineMatrix.slice();
          if (args.length >= 1 && args[0]) {
            emitTextRun(args[0]);
          }
          break;

        case 'nextLineSetSpacingShowText':
          // aw ac " string
          if (args.length >= 3) {
            state.leading = args[1] || state.leading;
            var nlMatrix3 = [1, 0, 0, 1, 0, -state.leading];
            state.textLineMatrix = multiplyMatrix(state.textLineMatrix, nlMatrix3);
            state.textMatrix = state.textLineMatrix.slice();
            if (args[2]) {
              emitTextRun(args[2]);
            }
          }
          break;

        // ----- Images -----
        case 'paintImageXObject':
          log('warning', '画像オブジェクトはサポートが限定的です', 'ImageXObject: ' + (args[0] || 'unknown'));
          // Emit a placeholder rectangle
          resolvePendingClip();
          var imgTf = transformAttr();
          elements.push(
            '<rect x="0" y="0" width="1" height="1" fill="#cccccc" fill-opacity="0.3"' +
            ' stroke="#999999" stroke-width="0.01" stroke-dasharray="0.02 0.02"' +
            (imgTf ? imgTf : '') + applyClip() + '/>'
          );
          break;

        case 'paintImageMaskXObject':
          log('warning', '画像マスクはサポートされていません', 'ImageMaskXObject');
          break;

        case 'paintInlineImageXObject':
          log('warning', 'インライン画像はサポートされていません', 'InlineImageXObject');
          break;

        // ----- Operators we intentionally ignore -----
        case 'constructPath':
          // pdf.js v3+ may combine multiple path ops into one constructPath call
          // args[0] = sub-op codes, args[1] = coordinates (may be Array or TypedArray)
          if (args.length >= 2 && args[0] && args[0].length > 0 && args[1]) {
            handleConstructPath(args[0], args[1]);
          }
          break;

        // ----- Form XObjects (embedded content) -----
        case 'paintFormXObjectBegin':
          stateStack.push(cloneState(state));
          groupStack.push({ clipId: activeClipId });
          if (args && args.length >= 2) {
            // args[0] = matrix, args[1] = bbox
            var fMatrix = args[0];
            if (Array.isArray(fMatrix) && fMatrix.length >= 6) {
              state.transform = multiplyMatrix(state.transform, fMatrix);
            }
          }
          break;

        case 'paintFormXObjectEnd':
          if (stateStack.length > 0) {
            state = stateStack.pop();
          }
          if (groupStack.length > 0) {
            var prevFormGroup = groupStack.pop();
            activeClipId = prevFormGroup.clipId;
          }
          break;

        case 'setCharSpacing':
        case 'setWordSpacing':
        case 'setHScale':
        case 'setTextRise':
        case 'setTextRenderingMode':
        case 'setRenderingIntent':
        case 'setFlatness':
        case 'markPoint':
        case 'markPointProps':
        case 'beginMarkedContent':
        case 'beginMarkedContentProps':
        case 'endMarkedContent':
        case 'beginCompat':
        case 'endCompat':
        case 'dependency':
          // Silently ignore these
          break;

        default:
          if (opName) {
            log('warning', '未対応のオペレータ: ' + opName, 'OPS ID: ' + fn);
          }
          break;
      }
    }

    // -------------------------------------------------------------------------
    // Text rendering helpers
    // -------------------------------------------------------------------------

    function extractTextString(glyphs) {
      if (typeof glyphs === 'string') return glyphs;
      if (!Array.isArray(glyphs)) return '';
      var result = '';
      for (var t = 0; t < glyphs.length; t++) {
        var glyph = glyphs[t];
        if (glyph && typeof glyph.unicode === 'string') {
          result += glyph.unicode;
        } else if (typeof glyph === 'string') {
          result += glyph;
        }
      }
      return result;
    }

    function emitTextRun(glyphs) {
      var text = extractTextString(glyphs);
      if (!text) return;

      resolvePendingClip();

      // Compute the full transform: page CTM * text matrix
      var fullMatrix = multiplyMatrix(state.transform, state.textMatrix);

      // Convert position from PDF coords (Y-up) to SVG coords (Y-down)
      // but keep text orientation upright (don't flip the glyph rendering)
      var svgMatrix = [
        fullMatrix[0], -fullMatrix[1],
        -fullMatrix[2], fullMatrix[3],
        fullMatrix[4], height - fullMatrix[5]
      ];

      var escaped = escapeXml(text);
      var el = '<text' +
        ' font-family="' + escapeXml(state.fontFamily) + '"' +
        ' font-size="' + r(Math.abs(state.fontSize)) + '"' +
        ' fill="' + state.fillColor + '"' +
        (state.fillOpacity < 1 ? ' fill-opacity="' + r(state.fillOpacity) + '"' : '') +
        ' transform="' + matrixToCSS(svgMatrix) + '"' +
        applyClip() +
        '>' + escaped + '</text>';
      textElements.push(el);

      // Advance text position (approximate: width = fontSize * charCount * 0.5)
      var advance = text.length * state.fontSize * 0.5;
      state.textMatrix = multiplyMatrix(state.textMatrix, [1, 0, 0, 1, advance, 0]);
    }

    function emitSpacedText(items) {
      if (!items || items.length === 0) return;

      for (var si = 0; si < items.length; si++) {
        var item = items[si];
        if (typeof item === 'number') {
          // Negative number = advance in thousandths of a unit of text space
          var offset = -item / 1000 * state.fontSize;
          state.textMatrix = multiplyMatrix(state.textMatrix, [1, 0, 0, 1, offset, 0]);
        } else {
          emitTextRun(item);
        }
      }
    }

    function handleConstructPath(ops, pathArgs) {
      var argIdx = 0;
      // Track current point for curveTo2 (PDF 'v' operator: cp1 = current point)
      var cpx = 0, cpy = 0;
      // Track subpath start for closePath
      var spx = 0, spy = 0;

      for (var ci = 0; ci < ops.length; ci++) {
        var op = ops[ci];
        if (op === PATH_OPS_MOVE_TO) {
          cpx = pathArgs[argIdx];
          cpy = pathArgs[argIdx + 1];
          spx = cpx; spy = cpy;
          currentPath += 'M' + r(cpx) + ' ' + r(cpy) + ' ';
          argIdx += 2;
        } else if (op === PATH_OPS_LINE_TO) {
          cpx = pathArgs[argIdx];
          cpy = pathArgs[argIdx + 1];
          currentPath += 'L' + r(cpx) + ' ' + r(cpy) + ' ';
          argIdx += 2;
        } else if (op === PATH_OPS_CURVE_TO) {
          // C cp1x cp1y cp2x cp2y endx endy
          var endx = pathArgs[argIdx + 4];
          var endy = pathArgs[argIdx + 5];
          currentPath += 'C' + r(pathArgs[argIdx]) + ' ' + r(pathArgs[argIdx + 1]) + ' ' +
                         r(pathArgs[argIdx + 2]) + ' ' + r(pathArgs[argIdx + 3]) + ' ' +
                         r(endx) + ' ' + r(endy) + ' ';
          cpx = endx; cpy = endy;
          argIdx += 6;
        } else if (op === PATH_OPS_CURVE_TO2) {
          // PDF 'v' operator: cp1 = current point, cp2 = (x2,y2), end = (x3,y3)
          // Must use full C command (SVG S is reflection-based, NOT current point)
          var v_cp2x = pathArgs[argIdx];
          var v_cp2y = pathArgs[argIdx + 1];
          var v_endx = pathArgs[argIdx + 2];
          var v_endy = pathArgs[argIdx + 3];
          currentPath += 'C' + r(cpx) + ' ' + r(cpy) + ' ' +
                         r(v_cp2x) + ' ' + r(v_cp2y) + ' ' +
                         r(v_endx) + ' ' + r(v_endy) + ' ';
          cpx = v_endx; cpy = v_endy;
          argIdx += 4;
        } else if (op === PATH_OPS_CURVE_TO3) {
          // PDF 'y' operator: cp1 = (x1,y1), cp2 = endpoint, end = (x3,y3)
          var y_cp1x = pathArgs[argIdx];
          var y_cp1y = pathArgs[argIdx + 1];
          var y_endx = pathArgs[argIdx + 2];
          var y_endy = pathArgs[argIdx + 3];
          currentPath += 'C' + r(y_cp1x) + ' ' + r(y_cp1y) + ' ' +
                         r(y_endx) + ' ' + r(y_endy) + ' ' +
                         r(y_endx) + ' ' + r(y_endy) + ' ';
          cpx = y_endx; cpy = y_endy;
          argIdx += 4;
        } else if (op === PATH_OPS_CLOSE_PATH) {
          currentPath += 'Z ';
          cpx = spx; cpy = spy;
        } else if (op === PATH_OPS_RECTANGLE) {
          var cx = pathArgs[argIdx];
          var cy = pathArgs[argIdx + 1];
          var cw = pathArgs[argIdx + 2];
          var ch = pathArgs[argIdx + 3];
          currentPath += 'M' + r(cx) + ' ' + r(cy) + ' ' +
                         'L' + r(cx + cw) + ' ' + r(cy) + ' ' +
                         'L' + r(cx + cw) + ' ' + r(cy + ch) + ' ' +
                         'L' + r(cx) + ' ' + r(cy + ch) + ' Z ';
          cpx = cx; cpy = cy;  // closePath returns to start
          spx = cx; spy = cy;
          argIdx += 4;
        } else {
          log('warning', 'constructPath内の未知のサブオペレータ: ' + op);
        }
      }
    }

    // -------------------------------------------------------------------------
    // Fallback: use pdf.js textContent if operator-based text extraction failed
    // -------------------------------------------------------------------------

    if (textElements.length === 0 && pageData.textContent && pageData.textContent.items) {
      var items = pageData.textContent.items;
      for (var ti = 0; ti < items.length; ti++) {
        var tcItem = items[ti];
        if (!tcItem.str || tcItem.str.trim() === '') continue;

        // textContent items have a transform [scaleX, skewY, skewX, scaleY, tx, ty]
        // Convert position to SVG coords but keep text upright
        var tcMatrix = tcItem.transform || [1, 0, 0, 1, 0, 0];
        var svgTcMatrix = [
          tcMatrix[0], -tcMatrix[1],
          -tcMatrix[2], tcMatrix[3],
          tcMatrix[4], height - tcMatrix[5]
        ];

        textElements.push(
          '<text' +
          ' font-family="sans-serif"' +
          ' font-size="' + r(Math.abs(tcMatrix[3]) || Math.abs(tcMatrix[0]) || 12) + '"' +
          ' fill="#000000"' +
          ' transform="' + matrixToCSS(svgTcMatrix) + '"' +
          '>' + escapeXml(tcItem.str) + '</text>'
        );
      }
    }

    // -------------------------------------------------------------------------
    // Assemble the final SVG
    // -------------------------------------------------------------------------

    var defsBlock = '';
    if (defs.length > 0) {
      defsBlock = '  <defs>\n    ' + defs.join('\n    ') + '\n  </defs>\n';
    }

    var svgContent = elements.join('\n    ');
    var textContent = textElements.join('\n    ');

    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg"' +
      ' viewBox="0 0 ' + r(width) + ' ' + r(height) + '"' +
      ' width="' + r(width) + 'px" height="' + r(height) + 'px">\n' +
      defsBlock +
      '  <g>\n    ' + svgContent + '\n  </g>\n' +
      (textContent ? '  <g>\n    ' + textContent + '\n  </g>\n' : '') +
      '</svg>';

    return svg;
  }

  /**
   * Build an empty/fallback SVG for a page.
   */
  function buildEmptySvg(width, height) {
    return '<svg xmlns="http://www.w3.org/2000/svg"' +
      ' viewBox="0 0 ' + r(width) + ' ' + r(height) + '"' +
      ' width="' + r(width) + 'px" height="' + r(height) + 'px">' +
      '</svg>';
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Convert a ParsedDocument to SVG strings.
   * @param {ParsedDocument} doc
   * @param {Function} onProgress - callback(pageNum, totalPages)
   * @returns {Promise<ConversionResult>}
   */
  async function convert(doc, onProgress) {
    if (!doc || !doc.pages || doc.pages.length === 0) {
      throw new Error('変換するページがありません。');
    }

    var totalPages = doc.pages.length;
    var resultPages = [];
    var allLogs = [];

    for (var i = 0; i < totalPages; i++) {
      var pageData = doc.pages[i];
      var pageLogs = [];

      var svgString;
      try {
        svgString = convertPage(pageData, i, pageLogs);
      } catch (err) {
        pageLogs.push({
          level: 'error',
          message: 'ページ ' + (i + 1) + ' の変換中にエラーが発生しました',
          details: err.message || String(err),
          page: i + 1
        });
        svgString = buildEmptySvg(pageData.width || 595, pageData.height || 842);
      }

      // Merge page logs into global logs
      for (var li = 0; li < pageLogs.length; li++) {
        allLogs.push(pageLogs[li]);
      }

      resultPages.push({
        pageNumber: i + 1,
        svgString: svgString,
        width: pageData.width,
        height: pageData.height
      });

      if (typeof onProgress === 'function') {
        onProgress(i + 1, totalPages);
      }

      // Yield control to prevent UI freezing on multi-page documents
      if (totalPages > 1) {
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
      }
    }

    return {
      pages: resultPages,
      logs: allLogs
    };
  }

  // Expose public API
  window.SVGConverter = {
    convert: convert
  };
})();
