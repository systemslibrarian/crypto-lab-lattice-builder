import { useEffect } from "react";

// The numbered exhibit strip under the hero. Beacon Run is the default view;
// the other five exhibits live in the original view (?mode=classic), so a link
// from one view to the other loads that view, and a link inside a view scrolls.
const EXHIBITS = [
  { title: "Signal puzzle", hash: "#game" },
  { title: "Vector Flight", hash: "#vector-flight" },
  { title: "Basis Match", hash: "#basis-match" },
  { title: "Toy keys & real ML-KEM", hash: "#advanced" },
  { title: "Explore basis changes", hash: "#expert" },
];

const num = (index: number) => String(index + 1).padStart(2, "0");

export default function ExhibitStrip({ classic }: { classic: boolean }) {
  // A strip link from the other view loads this one with a fragment, but React renders the
  // exhibits after the browser has looked for that fragment: bring the exhibit into view once.
  useEffect(() => {
    const target = location.hash ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null;
    target?.scrollIntoView({ block: "start", behavior: "instant" });
  }, []);

  return (
    <nav className="exhibit-strip" aria-label="Exhibits">
      <ol role="list">
        <li>
          <a className="exhibit-strip-item" href={classic ? "./#beacon-run" : "#beacon-run"} aria-current={classic ? undefined : "true"}>
            <span className="exhibit-strip-num" aria-hidden="true">{num(0)}</span> Beacon Run
          </a>
        </li>
        {EXHIBITS.map((exhibit, index) => (
          <li key={exhibit.hash}>
            <a className="exhibit-strip-item" href={classic ? exhibit.hash : `?mode=classic${exhibit.hash}`}>
              <span className="exhibit-strip-num" aria-hidden="true">{num(index + 1)}</span> {exhibit.title}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}
