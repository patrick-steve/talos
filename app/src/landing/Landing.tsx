// The landing page: the wordmark with the two ways in (demo terminal, dashboard), the Oct 10 story (scenes 1-6), then Scene 7 onward, which F-24 builds.
import { ShieldLogo } from "../ShieldLogo";
import { PATHS } from "../sections/copy";
import { Sections } from "../sections/Sections";
import { Scenes } from "./Scenes";
import "./landing.css";

export function Landing() {
  return (
    <>
      <header className="masthead">
        <ShieldLogo size={28} decorative />
        <span className="wordmark">Talos</span>
        {/* Two ways in: a demo in the terminal, or straight to the dashboard to use Talos. */}
        <nav className="masthead-paths" aria-label="Get started">
          <a href={PATHS.demo.href}>
            <span className="mp-label">Demo</span> Terminal
          </a>
          <a className="mp-use" href={PATHS.use.href}>
            <span className="mp-label">Use Talos</span> Dashboard
          </a>
        </nav>
      </header>
      <main className="landing">
        <Scenes />
        <Sections />
      </main>
    </>
  );
}
