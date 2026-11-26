// The repo's ESLint rules plus React hooks rules and browser globals.
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import root from "../eslint.config.js";

export default [
  { ignores: ["dist/"] },
  ...root,
  reactHooks.configs.flat.recommended,
  { languageOptions: { globals: globals.browser } },
];
