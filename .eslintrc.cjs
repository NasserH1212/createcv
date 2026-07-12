"use strict"

module.exports = {
  root: true,
  env: {
    browser: true,
    es2022: true,
  },
  extends: ["eslint:recommended"],
  parserOptions: {
    ecmaVersion: "latest",
    sourceType: "module",
  },
  ignorePatterns: ["node_modules/"],
  rules: {
    "no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
  },
  overrides: [
    {
      files: ["server/**/*.js", "tests/**/*.cjs", "*.cjs"],
      env: { browser: false, node: true, es2022: true },
      parserOptions: { sourceType: "script" },
      globals: {
        AbortSignal: "readonly",
        fetch: "readonly",
      },
    },
  ],
}
