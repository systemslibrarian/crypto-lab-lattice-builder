import { useEffect, useMemo, useRef, useState } from "react";
import AdvancedMode from "./AdvancedMode";
import ExpertMode from "./ExpertMode";
import VectorFlight from "./VectorFlight";
import BasisMatch from "./BasisMatch";
import { createSound, type Sound } from "./sound";
import {
  CAMPAIGN_LEVELS,
  CANDIDATES,
  latticeLength,
  makeDailyLevels,
  sameDirection,
  shortestOf,
  todayKey,
  type Level,
  type Vector,
} from "./lattice";

type Mode = "campaign" | "daily" | "practice";
type SectorRecord = { wrong: number; hint: boolean; perfect: boolean };

const TWIST_TOL = 3;
const PROJECTION_TOL = 5;
const START_SIGNAL = 3600;
const HINT_COST = 220;
const SITE_URL = "https://systemslibrarian.github.io/crypto-lab-lattice-builder/";
const OPENING_LINE = "The eight dots around HOME stay dark until the rows run straight. Work both dials — FIELD CLARITY has to reach LOCK.";

function formatScore(score: number) {
  return Math.max(0, score).toString().padStart(4, "0");
}

function hashNoise(a: number, b: number, seed: number) {
  const x = Math.sin(a * 127.1 + b * 311.7 + seed * 41.3) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function directionKey(vector: Vector) {
  const flip = vector[0] < 0 || (vector[0] === 0 && vector[1] < 0);
  const x = flip ? -vector[0] : vector[0];
  const y = flip ? -vector[1] : vector[1];
  return `${x},${y}`;
}

function readStore(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStore(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode or blocked storage — scores simply do not persist */
  }
}

function buzz(pattern: number | number[]) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* unsupported */
  }
}

function glyphFor(record: SectorRecord) {
  if (record.hint) return "◇";
  if (record.wrong > 0) return "◈";
  return "◆";
}

export default function Home() {
  const [dayKey] = useState(() => todayKey());
  const [mode, setMode] = useState<Mode>("campaign");
  const levels = useMemo(
    () => (mode === "daily" ? makeDailyLevels(dayKey) : CAMPAIGN_LEVELS),
    [dayKey, mode],
  );

  const [levelIndex, setLevelIndex] = useState(0);
  const [twist, setTwist] = useState(CAMPAIGN_LEVELS[0].initialTwist);
  const [projection, setProjection] = useState(CAMPAIGN_LEVELS[0].initialProjection);
  const [score, setScore] = useState(START_SIGNAL);
  const [solved, setSolved] = useState(false);
  const [complete, setComplete] = useState(false);
  const [feedback, setFeedback] = useState(OPENING_LINE);
  const [pulse, setPulse] = useState(false);
  const [flash, setFlash] = useState(false);
  const [wrongPicks, setWrongPicks] = useState<Vector[]>([]);
  const [hintUsed, setHintUsed] = useState(false);
  const [records, setRecords] = useState<SectorRecord[]>([]);
  const [muted, setMuted] = useState(() => readStore("lb:mute") === "1");
  const [best, setBest] = useState<number | null>(null);
  const [shareStatus, setShareStatus] = useState("");
  const [newBest, setNewBest] = useState(false);
  // Restarting throws away a run, so it asks once rather than acting on a misclick.
  const [confirmReset, setConfirmReset] = useState(false);
  // Measuring a dot is free and deliberate: hover or focus on a pointer device,
  // tap-to-arm then tap-to-take on touch. Nobody should have to judge by eye on
  // a board that residual jitter can make lie.
  const [preview, setPreview] = useState<Vector | null>(null);
  const [armed, setArmed] = useState<Vector | null>(null);

  const pulseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const soundRef = useRef<Sound | null>(null);
  const alignedRef = useRef(false);
  const gameRef = useRef<HTMLElement | null>(null);
  const pointerTypeRef = useRef<string>("mouse");

  const level = levels[levelIndex];
  const bestKey = mode === "daily" ? `lb:daily:v2:${dayKey}` : mode === "practice" ? "lb:best:practice:v1" : "lb:best:campaign:v2";
  const cleanChain = records.reduce((count, record) => !record.hint && record.wrong === 0 ? count + 1 : 0, 0);
  const runMedal = records.every(r => r.perfect && !r.hint && r.wrong === 0) ? "GOLD" : records.every(r => !r.hint && r.wrong === 0) ? "SILVER" : "BRONZE";

  const twistError = Math.abs(twist - level.targetTwist);
  const projectionError = Math.abs(projection - level.targetProjection);
  const clarity = Math.max(0, Math.min(100, 100 - twistError * 1.65 - projectionError * 0.82));
  const aligned = twistError <= TWIST_TOL && projectionError <= PROJECTION_TOL;
  const perfectLock = twistError === 0 && projectionError === 0;
  const precision = aligned
    ? clamp(Math.min(1 - twistError / TWIST_TOL, 1 - projectionError / PROJECTION_TOL), 0, 1)
    : 0;
  const pickBonus = 240 + Math.round(760 * Math.pow(precision, 1.35));
  const wrongCost = 120 + wrongPicks.length * 110;

  const shortest = useMemo(
    () => shortestOf(level.basisU, level.basisV),
    [level.basisU, level.basisV],
  );

  const revealed = useMemo(() => {
    const keys = new Set(wrongPicks.map(directionKey));
    if (solved) CANDIDATES.forEach((vector) => keys.add(directionKey(vector)));
    return keys;
  }, [solved, wrongPicks]);

  useEffect(() => {
    setBest(Number(readStore(bestKey)) || null);
  }, [bestKey]);

  useEffect(() => {
    return () => {
      if (pulseTimer.current) clearTimeout(pulseTimer.current);
      if (flashTimer.current) clearTimeout(flashTimer.current);
      if (resetTimer.current) clearTimeout(resetTimer.current);
      soundRef.current?.dispose();
    };
  }, []);

  function play(action: (sound: Sound) => void) {
    if (muted) return;
    if (!soundRef.current) soundRef.current = createSound();
    soundRef.current.setMuted(false);
    action(soundRef.current);
  }

  function toggleMute() {
    const next = !muted;
    setMuted(next);
    writeStore("lb:mute", next ? "1" : "0");
    soundRef.current?.setMuted(next);
  }

  useEffect(() => {
    if (aligned && !alignedRef.current && !solved && !complete) {
      setFlash(true);
      play((sound) => sound.lock());
      buzz(18);
      setFeedback("LOCK. The rows run straight and the eight dots are live. Hover or tap any dot to read its exact distance from HOME, then take the smallest.");
      if (flashTimer.current) clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFlash(false), 760);
    }
    alignedRef.current = aligned;
  }, [aligned, complete, solved]);

  const points = useMemo(() => {
    const result: Array<{ i: number; j: number; x: number; y: number }> = [];
    const theta = ((twist - level.targetTwist) * Math.PI) / 180;
    const shear = (projection - level.targetProjection) / 100;
    const noiseScale = level.noise * (1 - clarity / 118);

    for (let i = -4; i <= 4; i += 1) {
      for (let j = -4; j <= 4; j += 1) {
        const baseX = i * level.basisU[0] + j * level.basisV[0];
        const baseY = i * level.basisU[1] + j * level.basisV[1];
        const projectedX = baseX + shear * baseY * 1.12;
        const projectedY = baseY * (1 - Math.abs(shear) * 0.18);
        const rotatedX = projectedX * Math.cos(theta) - projectedY * Math.sin(theta);
        const rotatedY = projectedX * Math.sin(theta) + projectedY * Math.cos(theta);
        result.push({
          i,
          j,
          x: 300 + rotatedX + hashNoise(i, j, level.seed) * noiseScale,
          y: 280 + rotatedY + hashNoise(j, i, level.seed + 9) * noiseScale,
        });
      }
    }
    return result;
  }, [clarity, level, projection, twist]);

  const pointMap = useMemo(
    () => new Map(points.map((point) => [`${point.i},${point.j}`, point])),
    [points],
  );
  const origin = pointMap.get("0,0") ?? { x: 300, y: 280 };

  function sameVector(a: Vector | null, b: Vector) {
    return a !== null && a[0] === b[0] && a[1] === b[1];
  }

  function clarityFor(nextTwist: number, nextProjection: number) {
    return Math.max(
      0,
      Math.min(
        100,
        100 -
          Math.abs(nextTwist - level.targetTwist) * 1.65 -
          Math.abs(nextProjection - level.targetProjection) * 0.82,
      ),
    );
  }

  function updateTwist(value: number) {
    if (solved || complete) return;
    const next = clamp(Math.round(value), -30, 30);
    if (next === twist) return;
    setTwist(next);
    play((sound) => sound.tick(clarityFor(next, projection)));
    setFeedback("TWIST turns the whole field. Hunt the angle where the rows run dead straight.");
  }

  function updateProjection(value: number) {
    if (solved || complete) return;
    const next = clamp(Math.round(value), 0, 100);
    if (next === projection) return;
    setProjection(next);
    play((sound) => sound.tick(clarityFor(twist, next)));
    setFeedback("SLANT takes the lean out of the columns. Hunt spacing that repeats, row after row.");
  }

  function chooseVector(vector: Vector) {
    if (!aligned || solved || complete) return;
    if (sameDirection(vector, shortest)) {
      const earned = pickBonus;
      setSolved(true);
      setArmed(null);
      setScore((value) => value + earned);
      setRecords((list) => [...list, { wrong: wrongPicks.length, hint: hintUsed, perfect: perfectLock }]);
      play((sound) => sound.correct(perfectLock));
      buzz(perfectLock ? [12, 40, 22] : 24);
      setFeedback(
        perfectLock
          ? `Nearest dot, and dead centre on both dials. +${earned} signal. That is a shortest choice among the eight candidates.`
          : `Nearest dot — it is a shortest choice among the eight candidates. +${earned} signal. A tighter lock pays more.`,
      );
    } else {
      const length = Math.round(latticeLength(vector, level.basisU, level.basisV));
      if (wrongPicks.some((pick) => pick[0] === vector[0] && pick[1] === vector[1])) {
        setArmed(null);
        setFeedback(`Already taken — that dot is ${length} from HOME. One of the others is closer.`);
        return;
      }
      setWrongPicks((list) => [...list, vector]);
      setArmed(null);
      if (mode !== "practice") setScore((value) => Math.max(0, value - wrongCost));
      play((sound) => sound.wrong());
      setFeedback(`That dot is ${length} from HOME. Its distance stays on the board — one of the others is closer.`);
    }
  }

  function measureOrChoose(vector: Vector, index: number, length: number) {
    if (!aligned || solved || complete) {
      setFeedback("Not yet — straighten the rows first. The eight dots light up at LOCK.");
      return;
    }
    if (pointerTypeRef.current === "mouse" || sameVector(armed, vector)) {
      chooseVector(vector);
      return;
    }
    setArmed(vector);
    setPreview(vector);
    buzz(8);
    setFeedback(`DOT ${index + 1} · ${length} FROM HOME · TAP AGAIN TO TAKE IT`);
  }

  function usePulse() {
    if (pulse || solved || complete) return;
    if (pulseTimer.current) clearTimeout(pulseTimer.current);
    setPulse(true);
    setHintUsed(true);
    if (mode !== "practice") setScore((value) => Math.max(0, value - HINT_COST));
    play((sound) => sound.hint());
    setFeedback("The secret marks where both dials belong. Finding the nearest dot is still yours to do.");
    pulseTimer.current = setTimeout(() => setPulse(false), 2200);
  }

  function enterLevel(index: number, list: Level[]) {
    const next = list[index];
    setLevelIndex(index);
    setTwist(next.initialTwist);
    setProjection(next.initialProjection);
    setSolved(false);
    setWrongPicks([]);
    setHintUsed(false);
    setPulse(false);
    setFlash(false);
    setPreview(null);
    setArmed(null);
    alignedRef.current = false;
    setFeedback(OPENING_LINE);
  }

  function finishRun() {
    if (complete) return;
    setComplete(true);
    play((sound) => sound.finish());
    buzz(30);
    const stored = Number(readStore(bestKey)) || 0;
    const final = Math.max(0, score);
    if (final > stored) {
      writeStore(bestKey, String(final));
      setBest(final);
      setNewBest(true);
    } else {
      setBest(stored || null);
      setNewBest(false);
    }
  }

  function nextLevel() {
    if (levelIndex === levels.length - 1) {
      finishRun();
      return;
    }
    enterLevel(levelIndex + 1, levels);
  }

  function askReset() {
    if (resetTimer.current) clearTimeout(resetTimer.current);
    if (confirmReset) {
      setConfirmReset(false);
      restart();
      return;
    }
    setConfirmReset(true);
    resetTimer.current = setTimeout(() => setConfirmReset(false), 4000);
  }

  function restart() {
    setScore(START_SIGNAL);
    setComplete(false);
    setRecords([]);
    setShareStatus("");
    setNewBest(false);
    setConfirmReset(false);
    enterLevel(0, levels);
  }

  function switchMode(next: Mode) {
    if (next === mode) return;
    const list = next === "daily" ? makeDailyLevels(dayKey) : CAMPAIGN_LEVELS;
    setMode(next);
    setScore(START_SIGNAL);
    setComplete(false);
    setRecords([]);
    setShareStatus("");
    setNewBest(false);
    setConfirmReset(false);
    enterLevel(0, list);
  }

  function shareRun() {
    const header = mode === "daily" ? `DAILY ${dayKey}` : mode.toUpperCase();
    const glyphs = records.map(glyphFor).join(" ");
    const perfects = records.filter((record) => record.perfect).length;
    const lines = [
      `LATTICE BUILDER · ${header}`,
      `${glyphs}   SIGNAL ${formatScore(score)}`,
      `${mode === "practice" ? "PRACTICE COMPLETE" : `${runMedal} RUN`}`,
    ];
    if (perfects > 0) lines.push(`${perfects} perfect lock${perfects > 1 ? "s" : ""}`);
    lines.push(SITE_URL);
    const text = lines.join("\n");

    const fallback = () => {
      try {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        document.body.removeChild(area);
        setShareStatus("COPIED TO CLIPBOARD");
      } catch {
        setShareStatus("COPY UNAVAILABLE");
      }
    };

    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => setShareStatus("COPIED TO CLIPBOARD"), fallback);
    } else {
      fallback();
    }
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const section = gameRef.current;
      if (!section) return;

      // The board only owns these keys while the reader is actually at the board.
      // Focus inside another section, or a board scrolled off screen, means the
      // keystroke belongs to the browser — otherwise arrow keys stop scrolling
      // the page and H quietly spends signal on a field nobody is looking at.
      const focused = target !== null && target !== document.body && target !== document.documentElement;
      if (focused) {
        if (!section.contains(target)) return;
      } else {
        const box = section.getBoundingClientRect();
        if (box.bottom <= 0 || box.top >= window.innerHeight) return;
      }

      const inSlider = target?.tagName === "INPUT";
      const key = event.key.toLowerCase();

      if (key === "m") {
        event.preventDefault();
        toggleMute();
        return;
      }
      if (complete) {
        // Autorepeat from the keypress that finished the run must not restart it,
        // and Enter belongs to whatever control has focus.
        if (key === "enter" && !event.repeat && !target?.closest("button, a[href], input, select, textarea, [tabindex]")) {
          event.preventDefault();
          restart();
        }
        return;
      }
      if (key === "h" && !solved) {
        event.preventDefault();
        usePulse();
        return;
      }
      if (key === "enter" && solved) {
        if (target?.closest("button, a[href], [tabindex]")) return;
        event.preventDefault();
        nextLevel();
        return;
      }
      if (aligned && !solved && /^[1-8]$/.test(key)) {
        event.preventDefault();
        chooseVector(CANDIDATES[Number(key) - 1]);
        return;
      }
      if (inSlider) return;

      const step = event.shiftKey ? 5 : 1;
      if (key === "arrowleft") {
        event.preventDefault();
        updateTwist(twist - step);
      } else if (key === "arrowright") {
        event.preventDefault();
        updateTwist(twist + step);
      } else if (key === "arrowdown") {
        event.preventDefault();
        updateProjection(projection - step);
      } else if (key === "arrowup") {
        event.preventDefault();
        updateProjection(projection + step);
      }
    }

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const statusLabel = solved ? "NEAREST DOT FOUND" : aligned ? "PICK THE NEAREST DOT" : "ROWS STILL BENT";

  return (
    <main className="site-shell">
      <nav className="topbar" aria-label="Main navigation">
        <a className="brand" href="#game" aria-label="Lattice Builder home">
          <span className="brand-mark" aria-hidden="true"><i /><i /><i /><i /></span>
          <span>LATTICE / BUILDER</span>
        </a>
        <div className="topbar-tools">
          <div className="mode-switch" role="group" aria-label="Run type">
            <button className={mode === "campaign" ? "on" : ""} onClick={() => switchMode("campaign")} aria-pressed={mode === "campaign"}>CAMPAIGN</button>
            <button className={mode === "daily" ? "on" : ""} onClick={() => switchMode("daily")} aria-pressed={mode === "daily"}>DAILY</button>
            <button className={mode === "practice" ? "on" : ""} onClick={() => switchMode("practice")} aria-pressed={mode === "practice"}>PRACTICE</button>
          </div>
          <button className="sound-toggle" onClick={toggleMute} aria-pressed={!muted} aria-label={muted ? "Turn sound on" : "Turn sound off"}>
            {muted ? "◼ SOUND OFF" : "◗ SOUND ON"}
          </button>
          <div className="topbar-meta"><span className="live-dot" />PLAYABLE EXHIBIT</div>
        </div>
      </nav>

      <section className="game-section" id="game" ref={gameRef}>
        <header className="game-intro">
          <p className="eyebrow">CRYPTOGRAPHY LAB · FIND THE SIGNAL · FLY THE LATTICE</p>
          <h1>Eight dots.<br />Take the nearest.</h1>
          <p>Three fields have lost their signal. Tune the dials, lock onto the nearest dot, and bring them back online. Chase a gold run, or jump into Vector Flight and pilot your own route through the lattice.</p>
        </header>

        <div className="play-launcher" aria-label="Choose your game">
          <a className="ghost-button" href="./">BEACON RUN →</a>
          <a className="primary-button" href="#signal-game">RESTORE THE SIGNAL ↓</a>
          <a className="ghost-button" href="#vector-flight">VECTOR FLIGHT →</a>
          <a className="ghost-button" href="#basis-match">BASIS MATCH · NEW →</a>
          <a className="learn-link" href="#behind-the-puzzle">Explore the mathematics</a>
        </div>
        <details className="game-howto">
          <summary>First time? Your 20-second briefing</summary>
          <ol><li>Move TWIST and SLANT. The clarity meter rises as you get closer.</li><li>At LOCK, hover, focus, or tap the lit dots to compare their distances.</li><li>Pick a nearest dot. Either of the two opposite shortest dots counts.</li></ol>
          <p>Want a gentle start? Choose PRACTICE: hints and wrong picks cost nothing. All explanations stay open to everyone.</p>
        </details>

        <div className="game-frame" id="signal-game">
          <div className="game-hud">
            <div><span>FIELD</span><strong>{String(levelIndex + 1).padStart(2, "0")} / 0{levels.length}</strong></div>
            <div className="progress-track" role="progressbar" aria-label="Run progress" aria-valuemin={0} aria-valuemax={levels.length} aria-valuenow={levelIndex + (solved ? 1 : 0)} aria-valuetext={`Field ${levelIndex + 1} of ${levels.length}`}>
              {levels.map((item, index) => (
                <span className={index < levelIndex || (index === levelIndex && solved) ? "done" : index === levelIndex ? "active" : ""} key={`${item.codename}-${index}`} />
              ))}
            </div>
            <div className="score-readout">
              <span>SIGNAL</span><strong>{formatScore(score)}</strong>
              {best !== null && <em>BEST {formatScore(best)}</em>}
            </div>
          </div>

          <div className="mission-rewards">
            <span>{mode === "practice" ? "PRACTICE · FREE HINTS · NO PENALTIES" : "GOLD: 3 PERFECT, UNASSISTED PICKS · SILVER: 3 CLEAN PICKS"}</span>
            <strong>{cleanChain > 0 ? `${cleanChain} CLEAN PICK${cleanChain > 1 ? "S" : ""} IN A ROW ✦` : "THREE BEACONS TO BRING ONLINE"}</strong>
          </div>
          <div className="game-grid">
            <section className="field-panel" aria-label="Interactive lattice field">
              <div className="field-label">
                <span>{level.codename}{mode === "daily" ? ` · ${dayKey}` : ""}</span>
                <span>{solved ? "STEP 2 / 2 · DONE" : aligned ? "STEP 2 / 2 · TAP THE DOT NEAREST HOME" : "STEP 1 / 2 · STRAIGHTEN THE ROWS"}</span>
              </div>
              <svg
                className={`lattice-board ${aligned ? "is-aligned" : ""} ${flash ? "is-snapping" : ""} ${solved ? "field-restored" : ""}`}
                viewBox="0 0 600 560"
                role="group"
                aria-label={aligned ? "The rows are straight. Eight dots surround the home dot — choose the one nearest to it." : "A bent dot field. Use the twist and slant dials to straighten its rows."}
              >
                <defs>
                  <radialGradient id="fieldGlow" cx="50%" cy="47%" r="52%">
                    <stop offset="0%" stopColor="#18384a" stopOpacity=".44" />
                    <stop offset="100%" stopColor="#071014" stopOpacity="0" />
                  </radialGradient>
                  <filter id="softGlow" x="-100%" y="-100%" width="300%" height="300%">
                    <feGaussianBlur stdDeviation="5" result="blur" />
                    <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
                  </filter>
                  <pattern id="microGrid" width="24" height="24" patternUnits="userSpaceOnUse">
                    <path d="M 24 0 L 0 0 0 24" fill="none" stroke="#b8d6d0" strokeOpacity=".045" strokeWidth="1" />
                  </pattern>
                </defs>
                <rect width="600" height="560" fill="url(#fieldGlow)" />
                <rect width="600" height="560" fill="url(#microGrid)" />
                <circle cx="300" cy="280" r="198" className="scanner-ring ring-one" />
                <circle cx="300" cy="280" r="132" className="scanner-ring ring-two" />

                <g className="lattice-lines" aria-hidden="true">
                  {points.flatMap((point) => {
                    const nextI = pointMap.get(`${point.i + 1},${point.j}`);
                    const nextJ = pointMap.get(`${point.i},${point.j + 1}`);
                    return [
                      nextI ? <line key={`i-${point.i}-${point.j}`} x1={point.x} y1={point.y} x2={nextI.x} y2={nextI.y} /> : null,
                      nextJ ? <line key={`j-${point.i}-${point.j}`} x1={point.x} y1={point.y} x2={nextJ.x} y2={nextJ.y} /> : null,
                    ];
                  })}
                </g>
                <g className="lattice-points" aria-hidden="true">
                  {points.map((point) => {
                    const distance = Math.hypot(point.x - 300, point.y - 280);
                    if (distance > 305) return null;
                    return <circle key={`${point.i}-${point.j}`} cx={point.x} cy={point.y} r={point.i === 0 && point.j === 0 ? 5.5 : 3.1} opacity={Math.max(0.2, 1 - distance / 390)} />;
                  })}
                </g>

                {solved && <circle className="restore-ring" cx={origin.x} cy={origin.y} r="40" aria-hidden="true" />}
                {flash && <circle className="snap-ring" cx="300" cy="280" r="60" aria-hidden="true" />}

                <g className={`vector-layer ${aligned ? "" : "is-dormant"}`}>
                  {CANDIDATES.map((vector, index) => {
                    const endpoint = pointMap.get(`${vector[0]},${vector[1]}`);
                    if (!endpoint) return null;
                    const isWrong = wrongPicks.some((pick) => pick[0] === vector[0] && pick[1] === vector[1]);
                    const isCorrect = solved && sameDirection(vector, shortest);
                    const isLit = sameVector(preview, vector) || sameVector(armed, vector);
                    const length = Math.round(latticeLength(vector, level.basisU, level.basisV));
                    const isShown = aligned && (revealed.has(directionKey(vector)) || isLit);
                    const dx = endpoint.x - origin.x;
                    const dy = endpoint.y - origin.y;
                    const span = Math.hypot(dx, dy) || 1;
                    return (
                      <g
                        className={`vector-choice ${isLit ? "is-lit" : ""} ${isWrong ? "is-wrong" : ""} ${isCorrect ? "is-correct" : ""}`}
                        key={`${vector[0]}-${vector[1]}`}
                        role="button"
                        aria-hidden={!aligned}
                        tabIndex={aligned ? 0 : -1}
                        aria-label={`Dot ${index + 1} of 8, ${length} from home`}
                        onPointerDown={(event) => { pointerTypeRef.current = event.pointerType || "mouse"; }}
                        onPointerEnter={(event) => { if ((event.pointerType || "mouse") === "mouse") setPreview(vector); }}
                        onPointerLeave={() => setPreview(null)}
                        onFocus={() => setPreview(vector)}
                        onBlur={() => setPreview(null)}
                        onClick={() => measureOrChoose(vector, index, length)}
                        onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); chooseVector(vector); } }}
                      >
                        <line x1={origin.x} y1={origin.y} x2={endpoint.x} y2={endpoint.y} />
                        <circle className="hit-area" cx={endpoint.x} cy={endpoint.y} r="26" />
                        <circle className="route-node" cx={endpoint.x} cy={endpoint.y} r="9" />
                        <text className="route-index" x={endpoint.x} y={endpoint.y + 3}>{index + 1}</text>
                        {isShown && (
                          <text className="ray-length" x={endpoint.x + (dx / span) * 26} y={endpoint.y + (dy / span) * 26 + 3}>
                            {length}
                          </text>
                        )}
                      </g>
                    );
                  })}
                  <circle className="origin-pulse" cx={origin.x} cy={origin.y} r="17" />
                  <circle className="origin-core" cx={origin.x} cy={origin.y} r="7.5" />
                  <text className="origin-label" x={origin.x} y={origin.y + 26}>HOME</text>
                </g>

              </svg>

              <div className={`field-message ${aligned ? "ready" : ""}`} aria-live="polite">
                <span className="message-icon">{solved ? "✓" : aligned ? "◎" : "⌁"}</span>
                <div>
                  <strong>{statusLabel}{perfectLock && !solved ? " · PERFECT" : ""}</strong>
                  <p>{feedback}</p>
                </div>
              </div>

              {complete && (
                <div className="completion-card" role="dialog" aria-label="Mission complete">
                  <p>ALL {levels.length} FIELDS CLEARED</p>
                  <h2>{mode === "practice" ? "Practice complete." : `${runMedal} RUN.`}<br />Signal restored.</h2>
                  <p className="medal-explain">{mode === "practice" ? "Ready for a scored mission? Choose Campaign above." : runMedal === "GOLD" ? "Three perfect locks. Three clean picks. Beautiful flying." : runMedal === "SILVER" ? "Three clean picks! Perfect both dials next time for gold." : "Every beacon is back online. Try three picks without misses or hints for silver."}</p>
                  <div className="glyph-row" aria-label="Run summary">{records.map(glyphFor).join(" ")}</div>
                  <div className="final-score">
                    <span>FINAL SIGNAL</span><strong>{formatScore(score)}</strong>
                    {newBest ? <em>NEW BEST</em> : best !== null && <em>BEST {formatScore(best)}</em>}
                  </div>
                  <button className="primary-button" onClick={restart}>PLAY AGAIN</button>
                  <button className="ghost-button" onClick={shareRun}>COPY RESULT</button>
                  <p className="share-status" role="status">{shareStatus}</p>
                  <a className="flight-next-link" href="#vector-flight">NEXT ADVENTURE: VECTOR FLIGHT →</a>
                </div>
              )}
            </section>

            <aside className="control-panel">
              <div className="mission-block">
                <div className="mission-number">0{levelIndex + 1}</div>
                <div><p>{level.codename}</p><h2>{level.name}</h2></div>
              </div>
              <p className="mission-brief">{level.brief}</p>

              <div className="instruction-strip">
                <div className={!aligned ? "current" : "complete-step"}><span>1</span><p><strong>STRAIGHTEN</strong> Work both dials until the eight dots light up.</p></div>
                <div className={aligned && !solved ? "current" : solved ? "complete-step" : ""}><span>2</span><p><strong>{aligned || solved ? "NEAREST" : "NEAREST · NOT YET"}</strong> Tap the lit dot closest to HOME, the red centre dot.</p></div>
              </div>

              <div className="controls">
                <label>
                  <span className="control-title"><b>TWIST</b><output>{twist > 0 ? "+" : ""}{twist}°</output></span>
                  <span className="range-wrap">
                    <input type="range" min="-30" max="30" step="1" value={twist} aria-label="Twist — turn the whole field" onChange={(event) => updateTwist(Number(event.target.value))} />
                    {pulse && <i className="target-notch" style={{ left: `${((level.targetTwist + 30) / 60) * 100}%` }} />}
                  </span>
                  <small>TURN THE WHOLE FIELD · ← →</small>
                </label>

                <label>
                  <span className="control-title"><b>SLANT</b><output>{projection}%</output></span>
                  <span className="range-wrap">
                    <input type="range" min="0" max="100" step="1" value={projection} aria-label="Slant — straighten the lean of the field" onChange={(event) => updateProjection(Number(event.target.value))} />
                    {pulse && <i className="target-notch" style={{ left: `${level.targetProjection}%` }} />}
                  </span>
                  <small>STRAIGHTEN THE LEAN · ↑ ↓</small>
                </label>
              </div>

              <div className="clarity-block">
                <div className="clarity-label"><span>FIELD CLARITY</span><strong>{Math.round(clarity)}%</strong></div>
                <span className="clarity-mark">LOCK →</span>
                <div className={`clarity-meter ${aligned ? "is-locked" : ""}`}><i style={{ width: `${clarity}%` }} /></div>
                {aligned && !solved ? (
                  <p className="payout-line">
                    LOCK QUALITY {Math.round(precision * 100)}% · A CLEAN PICK PAYS <b>+{pickBonus}</b>
                    {wrongPicks.length > 0 ? ` · NEXT MISS −${mode === "practice" ? 0 : wrongCost}` : ""}
                  </p>
                ) : solved ? (
                  <p>Locked, and taken. That is a shortest choice among the eight candidates.</p>
                ) : (
                  <p>{clarity > 70
                    ? "Close. Small moves now — LOCK is the mark on the meter."
                    : twistError > TWIST_TOL && projectionError > PROJECTION_TOL
                      ? "Both dials are still out. Moving one alone will never reach LOCK."
                      : twistError > TWIST_TOL
                        ? "SLANT is in. TWIST still is not."
                        : "TWIST is in. SLANT still is not."}</p>
                )}
              </div>

              {solved && <div className="round-lesson" role="note" aria-label="What you just learned"><strong>What you just learned</strong><p>You compared lengths to find a nearest point among eight candidates. Whole-number combinations of U and V produce those lattice points. Straightening the view made the comparison easier; this geometric puzzle is not a general shortest-vector solver or an ML-KEM attack.</p></div>}

              {solved ? (
                <button className="primary-button" onClick={nextLevel} disabled={complete}>
                  {levelIndex === levels.length - 1 ? "FINISH RUN" : "ENTER NEXT FIELD"}<span>→</span>
                </button>
              ) : (
                <button className="pulse-button" onClick={usePulse} disabled={pulse}>
                  <span className="key-cap">H</span>
                  <span><strong>USE THE SECRET</strong><small>{mode === "practice" ? "FREE IN PRACTICE" : `−${HINT_COST} SIGNAL`}</small></span>
                  <span className="pulse-glyph">⌁</span>
                </button>
              )}
              <p className="hint-copy">In this game the secret marks where the dials belong. In ML-KEM, an encoded secret polynomial vector is one part of the receiver’s decapsulation key. Run the exchange below to see how the receiver uses that key to derive the shared secret.</p>
              <button
                className={`reset-run ${confirmReset ? "armed" : ""}`}
                onClick={askReset}
                disabled={complete}
              >
                {confirmReset ? "TAP AGAIN TO CONFIRM — THIS CLEARS THE RUN" : "RESTART THIS RUN"}
              </button>
              <p className="key-legend">KEYS · <b>← →</b> TWIST · <b>↑ ↓</b> SLANT · <b>SHIFT</b> ×5 · <b>1–8</b> PICK A DOT · <b>H</b> SECRET · <b>M</b> MUTE</p>
            </aside>
          </div>
        </div>
      </section>

      <VectorFlight play={play} />

      <BasisMatch play={play} />

      <section className="lesson-section" id="behind-the-puzzle">
        <div className="lesson-heading">
          <p className="eyebrow">BEHIND THE PUZZLE</p>
          <h2>The shape was always there.</h2>
          <p>A lattice is a pattern made from whole-number steps. These games let you explore that structure in two dimensions; real lattice cryptography uses much larger mathematical problems.</p>
        </div>
        <div className="lesson-grid">
          <article><span className="lesson-icon"><i className="dots-icon" /></span><p>01 / DISTORT</p><h3>The bad view</h3><p>Turn a clean grid, lean it over, bury it in jitter, and the same structure is still in there. Only your view of it changed.</p></article>
          <article><span className="lesson-icon"><i className="route-icon" /></span><p>02 / SEARCH</p><h3>Find the nearest dot</h3><p>Two vectors generate every dot on that board — that set of dots is a lattice, and HOME is where both sit at zero. The game compares eight candidates. The full Shortest Vector Problem asks for a shortest nonzero vector anywhere in the lattice; with an arbitrary basis, that vector may lie outside this little group. Finding the lattice point nearest a separate target is a different problem, the Closest Vector Problem. ML-KEM relies on Module Learning with Errors: learning a secret from noisy modular equations. Lattice reduction is an important attack technique, but these games are not simulations of that attack.</p></article>
          <article><span className="lesson-icon"><i className="key-icon" /></span><p>03 / UNLOCK</p><h3>The secret</h3><p>In this game the secret marks where the dials belong. In ML-KEM, an encoded vector of small polynomial coefficients is one part of a larger private decapsulation key. The receiver uses that key and a ciphertext to derive the same shared secret as the sender. A symmetric scheme then encrypts and authenticates the application message. Recovering the secret from the public noisy modular equations is a different problem from this dot search. <a href="https://doi.org/10.6028/NIST.FIPS.203">FIPS 203, §§2.2 and 7</a>.</p></article>
        </div>

        <div className="honesty-note">
          <span>MODEL NOTE</span>
          <p>The game above gives geometric intuition through a small, solvable puzzle. ML-KEM uses noisy modular equations over polynomial modules; its security depends on the full parameter set and the best available attacks. A secret good basis is not its private key. The <a href="#advanced">advanced section below</a> shows a toy noisy system followed by the core ML-KEM algorithms at real parameters, with their implementation limits stated alongside the exchange.</p>
          <p>Further reading: the supplied <a href="https://ceoeconomy.com/article/lattice-post-quantum-cryptography-explained-ml-kem-ml-dsa">CEO Economy lattice explainer (10 December 2026)</a> gives an accessible overview. Use <a href="https://csrc.nist.gov/pubs/fips/203/final">FIPS 203</a> for the algorithm and <a href="https://cirg.org/statements/1/">CIRG’s 30 November assessment</a> for the scope and cost of the reported quantum research. Quantum computers already exist. Fault tolerance keeps errors in check. Q-Day would require the capacity and speed to compromise a deployed public-key system in practice.</p>
        </div>
      </section>

      <AdvancedMode />

      <ExpertMode />

      <nav className="learning-links" aria-label="Explore further"><a href="#game">Signal puzzle</a><a href="#vector-flight">Vector Flight</a><a href="#basis-match">Basis Match</a><a href="#advanced">Toy keys &amp; real ML-KEM</a><a href="#expert">Explore basis changes</a></nav>

      <footer>
        <a className="brand" href="#game" aria-label="Lattice Builder home"><span className="brand-mark" aria-hidden="true"><i /><i /><i /><i /></span><span>LATTICE / BUILDER</span></a>
        <p>A playable introduction to the Shortest Vector Problem.</p>
        <a href="#game">RUN IT AGAIN ↑</a>
      </footer>
    </main>
  );
}
