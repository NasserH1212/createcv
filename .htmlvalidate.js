"use strict"

module.exports = {
  extends: ["html-validate:recommended"],
  rules: {
    "no-inline-style": "error",
    // The remaining Google Fonts stylesheet is generated dynamically and has
    // no stable SRI hash. CSP + no-referrer protect the request; removing or
    // self-hosting the font is tracked as a documented residual limitation.
    "require-sri": "off",
  },
}

