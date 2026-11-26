// The landing page: the wordmark, the Oct 10 story (scenes 1-6), then Scene 7 onward, which F-24 builds.
import { ShieldLogo } from "../ShieldLogo";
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
        <section className="landing-next" data-placeholder="F-24" aria-label="Scenes 7 onward, not built yet">
          <p>Placeholder: Scene 7 onward (your own address, how it works, the proof) comes in F-24.</p>
        </section>
      </main>
    </>
  );
}
