/**
 * PDF Parser Module
 * Reads .ai files (which contain PDF data) using pdf.js
 */
(function () {
  'use strict';

  var cancelled = false;
  var currentTask = null;

  /**
   * Check if the buffer starts with the %PDF header
   * @param {ArrayBuffer} buffer
   * @returns {boolean}
   */
  function hasPDFHeader(buffer) {
    if (buffer.byteLength < 5) {
      return false;
    }
    var bytes = new Uint8Array(buffer, 0, 5);
    // %PDF-
    return (
      bytes[0] === 0x25 && // %
      bytes[1] === 0x50 && // P
      bytes[2] === 0x44 && // D
      bytes[3] === 0x46 && // F
      bytes[4] === 0x2D    // -
    );
  }

  /**
   * Extract metadata from PDF document info
   * @param {Object} info - pdf.js document info object
   * @returns {Object}
   */
  function extractMetadata(info) {
    if (!info) {
      return {
        title: null,
        author: null,
        creator: null,
        producer: null,
        creationDate: null
      };
    }
    return {
      title: info.Title || null,
      author: info.Author || null,
      creator: info.Creator || null,
      producer: info.Producer || null,
      creationDate: info.CreationDate || null
    };
  }

  /**
   * Parse an .ai file buffer into a structured document
   * @param {ArrayBuffer} buffer - file content
   * @param {Function} onProgress - callback(pageNum, totalPages)
   * @returns {Promise<ParsedDocument>}
   */
  async function parse(buffer, onProgress) {
    cancelled = false;

    // Validate PDF header
    if (!hasPDFHeader(buffer)) {
      throw new Error('PDF互換データが見つかりません。このファイルは変換できません。');
    }

    if (typeof pdfjsLib === 'undefined') {
      throw new Error('pdf.js ライブラリが読み込まれていません。');
    }

    var pdfDocument = null;

    try {
      // Load the PDF document
      var loadingTask = pdfjsLib.getDocument({ data: buffer });
      currentTask = loadingTask;

      pdfDocument = await loadingTask.promise;
    } catch (err) {
      currentTask = null;
      if (cancelled) {
        throw new Error('解析がキャンセルされました。');
      }
      throw new Error('PDFの読み込みに失敗しました: ' + (err.message || String(err)));
    }

    currentTask = null;
    var totalPages = pdfDocument.numPages;
    var pages = [];

    // Extract metadata
    var metadata;
    try {
      var metaResult = await pdfDocument.getMetadata();
      metadata = extractMetadata(metaResult.info);
    } catch (err) {
      // Metadata extraction is non-critical
      metadata = extractMetadata(null);
    }

    // Process each page
    for (var i = 1; i <= totalPages; i++) {
      if (cancelled) {
        throw new Error('解析がキャンセルされました。');
      }

      var page;
      try {
        page = await pdfDocument.getPage(i);
      } catch (err) {
        throw new Error('ページ ' + i + ' の読み込みに失敗しました: ' + (err.message || String(err)));
      }

      var viewport = page.getViewport({ scale: 1.0 });

      var operatorList;
      try {
        operatorList = await page.getOperatorList();
      } catch (err) {
        throw new Error('ページ ' + i + ' の描画命令の取得に失敗しました: ' + (err.message || String(err)));
      }

      var textContent = null;
      try {
        textContent = await page.getTextContent();
      } catch (err) {
        // Text content extraction is non-critical; continue without it
        textContent = null;
      }

      pages.push({
        pageNumber: i,
        width: viewport.width,
        height: viewport.height,
        operators: operatorList,
        textContent: textContent
      });

      if (typeof onProgress === 'function') {
        onProgress(i, totalPages);
      }
    }

    return {
      pages: pages,
      metadata: metadata
    };
  }

  /**
   * Cancel an ongoing parsing operation
   */
  function cancel() {
    cancelled = true;
    if (currentTask && typeof currentTask.destroy === 'function') {
      currentTask.destroy();
    }
    currentTask = null;
  }

  // Expose public API
  window.PDFParser = {
    parse: parse,
    cancel: cancel
  };
})();
