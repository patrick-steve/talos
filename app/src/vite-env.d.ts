// The app's build-time settings (Vite injects VITE_* variables from the environment or .env).
interface ImportMetaEnv {
  /** The keeper's base URL for the sandbox page; defaults to the live server's /api. */
  readonly VITE_KEEPER_URL?: string;
}
