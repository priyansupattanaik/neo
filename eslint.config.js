const tseslint = require("@typescript-eslint/eslint-plugin");

module.exports = [
  { ignores: ["dist/**", "out/**", "node_modules/**"] },
  ...tseslint.configs["flat/recommended"],
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["src/services/transcription/interface.ts", "src/services/tts/interface.ts"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
];
