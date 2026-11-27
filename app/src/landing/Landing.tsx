// The landing page: the wordmark, the Oct 10 story (scenes 1-6), then Scene 7 onward, which F-24 builds.
import { ShieldLogo } from "../ShieldLogo";
import { Sections } from "../sections/Sections";
import { Scenes } from "./Scenes";
import "./landing.css";

export function Landing() {
  return (
    <>
      <header className="masthead">
        <ShieldLogo size={28} decorative />
        <span className="wordmark">Talos</span>
      </header>
      <main className="landing">
        <Scenes />
        <Sections />
      </main>
    </>
  );
}
