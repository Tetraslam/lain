import React from "react";

export interface NoveltyNode {
  nodeId: string;
  title: string;
  depth: number;
  rank: number;
  score: number;
  relative: number;
  isolation: number;
  drift: number | null;
  echo: { nodeId: string; title: string; similarity: number } | null;
  distinctiveTerms: string[];
}
export interface NoveltyReport { nodes: NoveltyNode[]; considered: number; mean: number }

function Bar({ value, wide }: { value: number; wide?: boolean }) {
  return (
    <span className={`surprise-bar${wide ? " wide" : ""}`}>
      <span className="surprise-bar-fill" style={{ width: `${Math.max(4, Math.round(value * 100))}%` }} />
    </span>
  );
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/**
 * Right-rail "surprise" panel: where the selected node sits in the graph's
 * novelty ranking (and why), plus the top of the ranking to jump between.
 * Purely lexical, computed server-side from the graph — no model calls.
 */
export function SurprisePanel({ report, selectedId, onSelect }: {
  report: NoveltyReport | null;
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  if (!report || report.nodes.length === 0) return null;
  const here = report.nodes.find((n) => n.nodeId === selectedId);
  const total = report.nodes.length;
  const top = report.nodes.slice(0, 5);

  return (
    <div className="context-section surprise-panel">
      <div className="context-title" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span>Surprise</span>
        <span style={{ fontSize: 11, fontWeight: 400, letterSpacing: 0, textTransform: "none" }}>{total} scored</span>
      </div>

      {here ? (
        <div className="surprise-here">
          <div className="surprise-rank">
            <span className="surprise-rank-n">#{here.rank}</span>
            <span className="surprise-rank-of"> of {total}</span>
            <Bar value={here.relative} wide />
            <span className="surprise-score">{here.score.toFixed(2)}</span>
          </div>
          {here.distinctiveTerms.length > 0 && (
            <div className="surprise-terms" title="Words this branch uses that no other branch does">
              {here.distinctiveTerms.map((t) => <span key={t} className="surprise-term">{t}</span>)}
            </div>
          )}
          <div className="context-item">
            <span className="cl">echo</span>{" "}
            {here.echo ? (
              <a href="#" onClick={(e) => { e.preventDefault(); onSelect(here.echo!.nodeId); }} title={`${here.echo.nodeId} — closest node in another branch`}>
                {clip(here.echo.title, 30)}
              </a>
            ) : <span className="cv">no other branch says anything like it</span>}
            {here.echo && <span className="cl"> {Math.round(here.echo.similarity * 100)}% alike</span>}
          </div>
          {here.drift !== null && (
            <div className="context-item"><span className="cl">drift</span> <span className="cv">{Math.round(here.drift * 100)}% from its parent</span></div>
          )}
        </div>
      ) : (
        <p className="surprise-note">
          {selectedId === "root" ? "The seed is what everything else is measured against." : "Not scored yet (no content)."}
        </p>
      )}

      <div className="surprise-list">
        {top.map((n) => (
          <button key={n.nodeId} className={`surprise-row${n.nodeId === selectedId ? " active" : ""}`} onClick={() => onSelect(n.nodeId)} title={n.distinctiveTerms.join(", ")}>
            <span className="surprise-row-rank">{n.rank}</span>
            <span className="surprise-row-title">{clip(n.title, 34)}</span>
            <Bar value={n.relative} />
          </button>
        ))}
      </div>
      <div className="surprise-hint"><strong>w</strong> jumps to the next surprise</div>
    </div>
  );
}
