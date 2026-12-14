/* QuizMario Classroom Teacher Account Guard (disabled per teacher request). */
(function (root) {
  "use strict";
  function noop() {}
  var api = {
    isTeacherIdentity: function () { return false; },
    isAcknowledged: function () { return true; },
    setAcknowledged: noop,
    evaluate: noop,
    BANNER_ID: "qm-teacher-guard-banner",
    MODAL_ID: "qm-teacher-guard-modal",
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.QuizMarioTeacherGuard = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
