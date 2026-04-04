/**
 * Logger Module
 * Simple logging system that stores conversion logs and can notify the UI.
 */
window.Logger = {
  _logs: [],
  _listeners: [],

  /**
   * Clear all logs.
   */
  clear: function () {
    this._logs = [];
  },

  /**
   * Add a log entry.
   * @param {string} level - 'info' | 'warning' | 'error'
   * @param {string} message - main message
   * @param {string|null} details - optional details
   * @param {number|null} page - page number
   */
  log: function (level, message, details, page) {
    var entry = {
      level: level,
      message: message,
      details: details || null,
      page: page || null,
      timestamp: Date.now()
    };
    this._logs.push(entry);

    for (var i = 0; i < this._listeners.length; i++) {
      try {
        this._listeners[i](entry);
      } catch (e) {
        // Prevent listener errors from breaking the logger
      }
    }
  },

  /**
   * Log an info message.
   */
  info: function (message, details, page) {
    this.log('info', message, details, page);
  },

  /**
   * Log a warning message.
   */
  warning: function (message, details, page) {
    this.log('warning', message, details, page);
  },

  /**
   * Log an error message.
   */
  error: function (message, details, page) {
    this.log('error', message, details, page);
  },

  /**
   * Get all logs, optionally filtered by level.
   * @param {string} filter - 'all' | 'warning' | 'error'
   * @returns {Array} filtered log entries
   */
  getLogs: function (filter) {
    if (!filter || filter === 'all') {
      return this._logs.slice();
    }
    return this._logs.filter(function (entry) {
      return entry.level === filter;
    });
  },

  /**
   * Get counts by level.
   * @returns {{ info: number, warning: number, error: number, total: number }}
   */
  getCounts: function () {
    var counts = { info: 0, warning: 0, error: 0, total: 0 };
    for (var i = 0; i < this._logs.length; i++) {
      var level = this._logs[i].level;
      if (counts.hasOwnProperty(level)) {
        counts[level]++;
      }
      counts.total++;
    }
    return counts;
  },

  /**
   * Subscribe to new log entries.
   * @param {Function} callback - called with (logEntry)
   */
  onLog: function (callback) {
    if (typeof callback === 'function') {
      this._listeners.push(callback);
    }
  },

  /**
   * Remove a listener.
   * @param {Function} callback
   */
  offLog: function (callback) {
    var idx = this._listeners.indexOf(callback);
    if (idx !== -1) {
      this._listeners.splice(idx, 1);
    }
  }
};
