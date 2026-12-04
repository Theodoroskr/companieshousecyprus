import { ArrowUpRight, Newspaper } from "lucide-react";
import { trackEvent } from "@/lib/analytics";

export const BUSINESSHUB_URL = "https://businesshub.cy/";

type CalloutProps = {
  /** Heading shown on the card. */
  title: string;
  /** One or two sentences explaining why the reader should visit. */
  body: string;
  /** Visible link text. */
  cta?: string;
  className?: string;
};

/** Card pointing readers to BusinessHub.cy, the group's Cyprus business news site. */
export function BusinessHubCallout({ title, body, cta = "Visit BusinessHub.cy", className }: CalloutProps) {
  return (
    <section
      className={`rounded-xl border bg-card p-6 shadow-panel ${className ?? ""}`}
      aria-label="Cyprus business news on BusinessHub.cy"
    >
      <h2 className="flex items-center gap-2 font-display text-lg font-semibold text-foreground">
        <Newspaper className="size-5 text-copper" /> {title}
      </h2>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{body}</p>
      <a
        href={BUSINESSHUB_URL}
        target="_blank"
        rel="noopener"
        onClick={() => {
          const path = window.location.pathname;
          const placement = path.startsWith("/company/") ? "company_profile" : path === "/statistics" ? "statistics" : "resources";
          trackEvent("businesshub_click", { placement, link_domain: "businesshub.cy" });
          window.__lovableEvents?.track?.("project.businesshub_click", { placement });
        }}
        className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-copper hover:underline"
      >
        {cta}
        <ArrowUpRight className="size-4" aria-hidden="true" />
      </a>
    </section>
  );
}
