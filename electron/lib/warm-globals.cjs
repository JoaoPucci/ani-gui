"use strict";

// A stand-in: the test beside it (warm-globals.test.cjs) holds what the
// warm-up must do, and fails until it does.
function warmGlobals() {}

module.exports = { warmGlobals };
