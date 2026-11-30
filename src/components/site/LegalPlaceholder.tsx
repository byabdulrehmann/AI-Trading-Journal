import { PageHead } from "./PageBlocks";

/**
 * A legal page that isn't written yet. It says so plainly, and lists only facts taken from how the product works,
 * for whoever writes the real text. Nothing here is presented as the final terms.
 */
export function LegalPlaceholder({ title, facts }: { title: string; facts: { heading: string; points: string[] }[] }) {
  return (
    <>
      <PageHead title={title} lede="This page is a placeholder. The final text is being prepared and will replace it before launch." />
      <section className="s-section pt-0">
        <div className="s-wrap max-w-3xl">
          <p className="s-body border-l-2 border-[var(--s-line)] pl-5 text-[16px]" role="note">
            Not the final {title.toLowerCase()}. What follows is a plain description of how the product handles this today, so the
            people writing the real text start from the facts.
          </p>
          {facts.map((f) => (
            <div key={f.heading} className="mt-12 border-t border-[var(--s-line)] pt-6">
              <h2 className="s-display s-h3">{f.heading}</h2>
              <ul className="s-body mt-4 list-disc space-y-2 pl-5 text-[16px]">
                {f.points.map((p) => <li key={p}>{p}</li>)}
              </ul>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
