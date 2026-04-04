/**
 * Main Application Module
 * Orchestrates the entire Adobe Illustrator to SVG conversion flow.
 */
window.App = {
  // State
  currentFile: null,
  currentBuffer: null,  // keep ArrayBuffer for canvas rendering & dump
  parsedDoc: null,       // keep parsed doc for operator dump
  conversionResult: null,
  currentPage: 0,
  zoomLevel: 1.0,
  canvasVisible: false,

  // Cached DOM references
  _els: {},

  /**
   * Initialize the app: cache DOM elements, set up event listeners, show upload screen.
   */
  init: function () {
    var self = this;

    // Cache DOM element references (matching actual HTML IDs)
    this._els = {
      // Screens
      uploadScreen: document.getElementById('upload-screen'),
      convertingScreen: document.getElementById('converting-screen'),
      resultScreen: document.getElementById('result-screen'),

      // Drop zone & file input
      dropZone: document.getElementById('drop-zone'),
      fileInput: document.getElementById('file-input'),

      // Progress
      progressBar: document.getElementById('progress-bar'),
      convertingStatus: document.getElementById('converting-status'),

      // Preview
      svgPreview: document.getElementById('svg-preview'),

      // Log panel
      logEntries: document.getElementById('log-entries'),
      logCount: document.getElementById('log-count'),

      // Buttons
      downloadBtn: document.getElementById('download-btn'),
      reconvertBtn: document.getElementById('reconvert-btn'),
      cancelBtn: document.getElementById('cancel-btn'),

      // Zoom
      zoomInBtn: document.getElementById('zoom-in-btn'),
      zoomOutBtn: document.getElementById('zoom-out-btn'),
      fitViewBtn: document.getElementById('fit-view-btn'),

      // Page navigation
      pageSelectorGroup: document.getElementById('page-selector-group'),
      prevPageBtn: document.getElementById('prev-page-btn'),
      nextPageBtn: document.getElementById('next-page-btn'),
      pageIndicator: document.getElementById('page-indicator'),

      // Canvas comparison
      toggleCanvasBtn: document.getElementById('toggle-canvas-btn'),
      canvasPreview: document.getElementById('canvas-preview'),
      pdfCanvas: document.getElementById('pdf-canvas'),
      dumpOpsBtn: document.getElementById('dump-ops-btn'),

      // Status bar
      fileInfo: document.getElementById('file-info'),
      processingStatus: document.getElementById('processing-status')
    };

    // --- Event Listeners ---

    // 1. Drag & Drop on #drop-zone
    if (this._els.dropZone) {
      this._els.dropZone.addEventListener('dragenter', function (e) {
        e.preventDefault();
        this.classList.add('drag-over');
      });

      this._els.dropZone.addEventListener('dragover', function (e) {
        e.preventDefault();
        this.classList.add('drag-over');
      });

      this._els.dropZone.addEventListener('dragleave', function () {
        this.classList.remove('drag-over');
      });

      this._els.dropZone.addEventListener('drop', function (e) {
        e.preventDefault();
        this.classList.remove('drag-over');
        var files = e.dataTransfer && e.dataTransfer.files;
        if (files && files.length > 0) {
          self.handleFile(files[0]);
        }
      });

      // 2. Click on #drop-zone triggers file input
      this._els.dropZone.addEventListener('click', function () {
        if (self._els.fileInput) {
          self._els.fileInput.click();
        }
      });
    }

    // 3. File input change
    if (this._els.fileInput) {
      this._els.fileInput.addEventListener('change', function () {
        if (this.files && this.files.length > 0) {
          self.handleFile(this.files[0]);
        }
      });
    }

    // 4. Cancel button
    if (this._els.cancelBtn) {
      this._els.cancelBtn.addEventListener('click', function () {
        if (window.PDFParser && typeof window.PDFParser.cancel === 'function') {
          window.PDFParser.cancel();
        }
        self.showScreen('upload-screen');
      });
    }

    // 5. Download button
    if (this._els.downloadBtn) {
      this._els.downloadBtn.addEventListener('click', function () {
        self.downloadSVG();
      });
    }

    // 6. Reconvert button (reset)
    if (this._els.reconvertBtn) {
      this._els.reconvertBtn.addEventListener('click', function () {
        self.reset();
      });
    }

    // 7. Zoom buttons
    if (this._els.zoomInBtn) {
      this._els.zoomInBtn.addEventListener('click', function () {
        self.setZoom(self.zoomLevel + 0.25);
      });
    }
    if (this._els.zoomOutBtn) {
      this._els.zoomOutBtn.addEventListener('click', function () {
        self.setZoom(self.zoomLevel - 0.25);
      });
    }
    if (this._els.fitViewBtn) {
      this._els.fitViewBtn.addEventListener('click', function () {
        self.fitToView();
      });
    }

    // 8. Canvas comparison toggle
    if (this._els.toggleCanvasBtn) {
      this._els.toggleCanvasBtn.addEventListener('click', function () {
        self.toggleCanvasPreview();
      });
    }

    // 8b. Operator dump button
    if (this._els.dumpOpsBtn) {
      this._els.dumpOpsBtn.addEventListener('click', function () {
        self.downloadOperatorDump();
      });
    }

    // 9. Page navigation
    if (this._els.prevPageBtn) {
      this._els.prevPageBtn.addEventListener('click', function () {
        if (self.currentPage > 0) {
          self.showPage(self.currentPage - 1);
        }
      });
    }
    if (this._els.nextPageBtn) {
      this._els.nextPageBtn.addEventListener('click', function () {
        if (
          self.conversionResult &&
          self.currentPage < self.conversionResult.pages.length - 1
        ) {
          self.showPage(self.currentPage + 1);
        }
      });
    }

    // 9. Log filter buttons
    var logFilterBtns = document.querySelectorAll('.log-filter-btn');
    for (var i = 0; i < logFilterBtns.length; i++) {
      logFilterBtns[i].addEventListener('click', function () {
        for (var j = 0; j < logFilterBtns.length; j++) {
          logFilterBtns[j].classList.remove('active');
        }
        this.classList.add('active');
        self.updateLogPanel();
      });
    }

    // 10. Logger listener for real-time log updates
    Logger.onLog(function () {
      self.updateLogPanel();
    });

    // Show upload screen
    this.showScreen('upload-screen');
  },

  /**
   * Handle file selection and validation.
   * @param {File} file
   */
  handleFile: function (file) {
    if (!file) {
      return;
    }

    // Validate file size (500 MB max)
    if (file.size > 500 * 1024 * 1024) {
      alert('ファイルサイズが500MBを超えています');
      return;
    }

    // Validate file extension
    if (!file.name.toLowerCase().endsWith('.ai')) {
      alert('AIファイルを選択してください');
      return;
    }

    this.currentFile = file;

    // Update status bar
    if (this._els.fileInfo) {
      this._els.fileInfo.textContent = file.name + ' (' + this.formatFileSize(file.size) + ')';
    }

    this.startConversion();
  },

  /**
   * Start the conversion process.
   */
  startConversion: async function () {
    var self = this;

    this.showScreen('converting-screen');
    Logger.clear();
    Logger.info('変換開始: ' + this.currentFile.name);

    // Update progress
    this._setProgress(0, '読み込み中...');

    // Read file as ArrayBuffer
    var buffer;
    try {
      buffer = await new Promise(function (resolve, reject) {
        var reader = new FileReader();
        reader.onload = function () {
          resolve(reader.result);
        };
        reader.onerror = function () {
          reject(new Error('ファイルの読み込みに失敗しました'));
        };
        reader.readAsArrayBuffer(self.currentFile);
      });
    } catch (err) {
      Logger.error(err.message);
      alert(err.message);
      setTimeout(function () {
        self.showScreen('upload-screen');
      }, 500);
      return;
    }

    try {
      // Parse
      self.currentBuffer = buffer;
      var parsed = await window.PDFParser.parse(buffer, function (pageNum, total) {
        var pct = (pageNum / total) * 50;
        self._setProgress(pct, 'PDFデータを読み込み中... (ページ ' + pageNum + '/' + total + ')');
      });
      self.parsedDoc = parsed;

      // Convert
      self._setProgress(50, 'SVGに変換中...');
      var result = await window.SVGConverter.convert(parsed, function (pageNum, total) {
        var pct = 50 + (pageNum / total) * 50;
        self._setProgress(pct, 'SVGに変換中... (ページ ' + pageNum + '/' + total + ')');
      });

      self.conversionResult = result;
      Logger.info('変換完了');

      // Import logs from converter
      if (result.logs) {
        for (var i = 0; i < result.logs.length; i++) {
          var logEntry = result.logs[i];
          Logger.log(logEntry.level, logEntry.message, logEntry.details, logEntry.page);
        }
      }

      // Show result
      self.showScreen('result-screen');
      self.showPage(0);
      self.updateLogPanel();

      // Show page selector if multi-page
      if (result.pages && result.pages.length > 1 && self._els.pageSelectorGroup) {
        self._els.pageSelectorGroup.style.display = 'flex';
      }

      // Update status
      if (self._els.processingStatus) {
        var counts = Logger.getCounts();
        self._els.processingStatus.textContent =
          '変換完了 - ' + result.pages.length + 'ページ' +
          (counts.warning > 0 ? ', 警告: ' + counts.warning : '') +
          (counts.error > 0 ? ', エラー: ' + counts.error : '');
      }
    } catch (err) {
      Logger.error(err.message);
      if (self._els.processingStatus) {
        self._els.processingStatus.textContent = err.message;
      }
      alert(err.message);
      setTimeout(function () {
        self.showScreen('upload-screen');
      }, 500);
    }
  },

  /**
   * Show a specific screen, hiding all others.
   * @param {string} screenId
   */
  showScreen: function (screenId) {
    var screens = [this._els.uploadScreen, this._els.convertingScreen, this._els.resultScreen];
    for (var i = 0; i < screens.length; i++) {
      if (screens[i]) {
        screens[i].classList.remove('active');
      }
    }
    var target = document.getElementById(screenId);
    if (target) {
      target.classList.add('active');
    }
  },

  /**
   * Show a specific page of the conversion result.
   * @param {number} pageNum
   */
  showPage: function (pageNum) {
    if (!this.conversionResult || !this.conversionResult.pages) {
      return;
    }
    if (pageNum < 0 || pageNum >= this.conversionResult.pages.length) {
      return;
    }

    this.currentPage = pageNum;

    // Render SVG - pages contain { pageNumber, svgString, width, height }
    var page = this.conversionResult.pages[pageNum];
    if (this._els.svgPreview) {
      this._els.svgPreview.innerHTML = page.svgString || '';
    }

    // Apply current zoom
    this._applyZoom();

    // Update page indicator
    if (this._els.pageIndicator) {
      this._els.pageIndicator.textContent =
        (pageNum + 1) + ' / ' + this.conversionResult.pages.length;
    }
  },

  /**
   * Set zoom level.
   * @param {number} level
   */
  setZoom: function (level) {
    level = Math.max(0.1, Math.min(5.0, level));
    this.zoomLevel = level;
    this._applyZoom();
  },

  /**
   * Fit the SVG preview to the container.
   */
  fitToView: function () {
    if (!this._els.svgPreview || !this.conversionResult || !this.conversionResult.pages) {
      return;
    }

    var container = this._els.svgPreview;
    var containerWidth = container.clientWidth;
    var containerHeight = container.clientHeight;

    if (containerWidth === 0 || containerHeight === 0) {
      return;
    }

    var page = this.conversionResult.pages[this.currentPage];
    var svgWidth = page.width || containerWidth;
    var svgHeight = page.height || containerHeight;

    var scaleX = containerWidth / svgWidth;
    var scaleY = containerHeight / svgHeight;
    var scale = Math.min(scaleX, scaleY, 1.0);

    this.setZoom(scale);
  },

  /**
   * Toggle canvas preview (pdf.js rendering) alongside SVG.
   */
  toggleCanvasPreview: function () {
    this.canvasVisible = !this.canvasVisible;
    if (this._els.canvasPreview) {
      this._els.canvasPreview.style.display = this.canvasVisible ? 'flex' : 'none';
    }
    if (this.canvasVisible) {
      this.renderCanvasPreview();
    }
  },

  /**
   * Render the current page using pdf.js canvas rendering (the "correct" display).
   */
  renderCanvasPreview: async function () {
    if (!this.currentBuffer || !this._els.pdfCanvas) return;

    try {
      var pdfDoc = await pdfjsLib.getDocument({ data: this.currentBuffer.slice(0) }).promise;
      var page = await pdfDoc.getPage(this.currentPage + 1);
      var scale = 1.5;
      var viewport = page.getViewport({ scale: scale });

      var canvas = this._els.pdfCanvas;
      canvas.width = viewport.width;
      canvas.height = viewport.height;

      var ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport: viewport }).promise;
    } catch (err) {
      Logger.error('Canvas描画エラー: ' + err.message);
    }
  },

  /**
   * Download operator dump as JSON for debugging.
   */
  downloadOperatorDump: function () {
    if (!this.parsedDoc || !this.parsedDoc.pages) {
      alert('変換データがありません');
      return;
    }

    var self = this;
    var opsMap = {};
    if (typeof pdfjsLib !== 'undefined' && pdfjsLib.OPS) {
      for (var name in pdfjsLib.OPS) {
        if (pdfjsLib.OPS.hasOwnProperty(name)) {
          opsMap[pdfjsLib.OPS[name]] = name;
        }
      }
    }

    var dump = {
      metadata: this.parsedDoc.metadata,
      pages: this.parsedDoc.pages.map(function (page) {
        var ops = page.operators;
        var readable = [];
        if (ops && ops.fnArray && ops.argsArray) {
          for (var i = 0; i < ops.fnArray.length; i++) {
            var fnId = ops.fnArray[i];
            var opName = opsMap[fnId] || ('unknown_' + fnId);
            var args = ops.argsArray[i];
            // Serialize args safely (skip huge arrays like image data)
            var safeArgs;
            try {
              safeArgs = JSON.parse(JSON.stringify(args, function (key, val) {
                if (val instanceof Uint8Array || val instanceof Uint8ClampedArray) {
                  return '[TypedArray length=' + val.length + ']';
                }
                // Convert Float32Array/Float64Array to readable plain arrays
                if (val instanceof Float32Array || val instanceof Float64Array) {
                  return Array.from(val);
                }
                // Handle any other TypedArrays
                if (ArrayBuffer.isView(val) && !(val instanceof DataView)) {
                  if (val.length > 100) {
                    return '[TypedArray length=' + val.length + ']';
                  }
                  return Array.from(val);
                }
                if (Array.isArray(val) && val.length > 100) {
                  return '[Array length=' + val.length + ']';
                }
                return val;
              }));
            } catch (e) {
              safeArgs = '[unserializable]';
            }
            readable.push({ op: opName, id: fnId, args: safeArgs });
          }
        }
        return {
          pageNumber: page.pageNumber,
          width: page.width,
          height: page.height,
          operatorCount: readable.length,
          operators: readable,
          textContentItems: page.textContent ? page.textContent.items.map(function (item) {
            return { str: item.str, transform: item.transform, width: item.width, height: item.height };
          }) : []
        };
      })
    };

    var json = JSON.stringify(dump, null, 2);
    var blob = new Blob([json], { type: 'application/json' });
    var url = URL.createObjectURL(blob);

    var baseName = this.currentFile ? this.currentFile.name.replace(/\.ai$/i, '') : 'dump';
    var a = document.createElement('a');
    a.href = url;
    a.download = baseName + '_operators.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  },

  /**
   * Download the current SVG page.
   */
  downloadSVG: function () {
    if (!this.conversionResult || !this.conversionResult.pages) {
      return;
    }

    var page = this.conversionResult.pages[this.currentPage];
    if (!page || !page.svgString) {
      return;
    }

    var blob = new Blob([page.svgString], { type: 'image/svg+xml' });
    var url = URL.createObjectURL(blob);

    var baseName = this.currentFile
      ? this.currentFile.name.replace(/\.ai$/i, '')
      : 'converted';

    var fileName;
    if (this.conversionResult.pages.length > 1) {
      fileName = baseName + '_page' + (this.currentPage + 1) + '.svg';
    } else {
      fileName = baseName + '.svg';
    }

    var a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  },

  /**
   * Update the log panel with current logs.
   */
  updateLogPanel: function () {
    // Get active filter from data-filter attribute
    var filter = 'all';
    var activeBtn = document.querySelector('.log-filter-btn.active');
    if (activeBtn) {
      filter = activeBtn.getAttribute('data-filter');
    }

    var logs = Logger.getLogs(filter);
    var counts = Logger.getCounts();

    // Icon map
    var iconMap = {
      info: 'fa-circle-info',
      warning: 'fa-triangle-exclamation',
      error: 'fa-circle-xmark'
    };

    // Build HTML
    var html = '';
    for (var i = 0; i < logs.length; i++) {
      var entry = logs[i];
      var icon = iconMap[entry.level] || 'fa-circle-info';

      html += '<div class="log-entry log-' + entry.level + '">';
      html += '<span class="log-entry-icon"><i class="fa-solid ' + icon + '"></i></span>';
      html += '<div class="log-entry-content">';
      html += '<div class="log-entry-message">' + this._escapeHTML(entry.message) + '</div>';
      if (entry.details) {
        html += '<div class="log-entry-details">' + this._escapeHTML(entry.details) + '</div>';
      }
      if (entry.page != null) {
        html += '<div class="log-entry-details">ページ ' + entry.page + '</div>';
      }
      html += '</div>';
      html += '</div>';
    }

    if (this._els.logEntries) {
      this._els.logEntries.innerHTML = html;
    }

    // Update count badge
    if (this._els.logCount) {
      this._els.logCount.textContent = counts.total;
    }
  },

  /**
   * Reset to initial state.
   */
  reset: function () {
    this.currentFile = null;
    this.currentBuffer = null;
    this.parsedDoc = null;
    this.conversionResult = null;
    this.currentPage = 0;
    this.zoomLevel = 1.0;
    this.canvasVisible = false;

    // Clear file input
    if (this._els.fileInput) {
      this._els.fileInput.value = '';
    }

    // Clear Logger
    Logger.clear();

    // Clear preview
    if (this._els.svgPreview) {
      this._els.svgPreview.innerHTML = '';
    }

    // Clear status bar
    if (this._els.fileInfo) {
      this._els.fileInfo.textContent = '';
    }
    if (this._els.processingStatus) {
      this._els.processingStatus.textContent = '';
    }

    // Clear log panel
    if (this._els.logEntries) {
      this._els.logEntries.innerHTML = '';
    }
    if (this._els.logCount) {
      this._els.logCount.textContent = '0';
    }

    // Hide page selector
    if (this._els.pageSelectorGroup) {
      this._els.pageSelectorGroup.style.display = 'none';
    }

    // Hide canvas preview
    if (this._els.canvasPreview) {
      this._els.canvasPreview.style.display = 'none';
    }

    this.showScreen('upload-screen');
  },

  // --- Utility Methods ---

  /**
   * Format file size for display.
   * @param {number} bytes
   * @returns {string}
   */
  formatFileSize: function (bytes) {
    if (bytes < 1024) {
      return bytes + ' B';
    }
    if (bytes < 1048576) {
      return (bytes / 1024).toFixed(1) + ' KB';
    }
    return (bytes / 1048576).toFixed(1) + ' MB';
  },

  /**
   * Set progress bar value and text.
   * @param {number} pct - percentage 0-100
   * @param {string} text
   */
  _setProgress: function (pct, text) {
    if (this._els.progressBar) {
      this._els.progressBar.style.width = Math.min(100, Math.max(0, pct)) + '%';
    }
    if (this._els.convertingStatus) {
      this._els.convertingStatus.textContent = text || '';
    }
  },

  /**
   * Apply the current zoom level to the SVG preview.
   */
  _applyZoom: function () {
    if (this._els.svgPreview) {
      this._els.svgPreview.style.transformOrigin = 'center center';
      this._els.svgPreview.style.transform = 'scale(' + this.zoomLevel + ')';
    }
  },

  /**
   * Escape HTML to prevent XSS in log output.
   * @param {string} str
   * @returns {string}
   */
  _escapeHTML: function (str) {
    if (!str) return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
};

// Initialize the app when the DOM is ready
document.addEventListener('DOMContentLoaded', function () {
  App.init();
});
