import { createFileRoute } from "@tanstack/react-router";
import { listChangedCompanies, runDailyChangeFeed } from "@/lib/change-feed.server";
import { CHANGE_FEED_MAX_ITEMS, changeFeedWindowStart } from "@/lib/change-feed";

/**
 * Daily feed of updated company IDs.
 *
 * GET  — public, read-only list of company IDs changed in the window plus the
 *        last few job runs. Only registry data (public by design) is exposed.
 * POST — scheduled trigger (platform cron secret required):
 *        regenerates sitemap chunk metadata and submits ONLY the changed
 *        profiles to IndexNow.
 */

export const Route = createFileRoute("/api/public/change-feed")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const since = url.searchParams.get("since");
        const limitParam = Number(url.searchParams.get("limit"));
        try {
          const [feed] = await Promise.all([
            listChangedCompanies({
              // Without an explicit `since`, the public feed always covers a fixed
              // look-back period. It never derives the window from the private
              // job-run records, which would reveal when the job last ran.
              since:
                since && !Number.isNaN(new Date(since).getTime())
                  ? new Date(since).toISOString()
                  : changeFeedWindowStart(null),
              limit: Number.isFinite(limitParam) && limitParam > 0 ? limitParam : CHANGE_FEED_MAX_ITEMS,
            }),
          ]);
          return Response.json(
            {
              generatedAt: new Date().toISOString(),
              windowStart: feed.windowStart,
              windowEnd: feed.windowEnd,
              count: feed.items.length,
              truncated: feed.truncated,
              ids: feed.items.map((item) => item.id),
              companies: feed.items,
            },
            { headers: { "cache-control": "public, max-age=300" } },
          );
        } catch (error) {
          console.error("[change-feed] GET failed", error);
          return Response.json({ error: "change feed unavailable" }, { status: 500 });
        }
      },
      POST: async ({ request }) => {
        const { authorizeScheduler } = await import("@/lib/job-secret.server");
        const unauthorized = await authorizeScheduler(request, "change_feed");
        if (unauthorized) return unauthorized;
        try {
          const result = await runDailyChangeFeed();
          return Response.json(result, {
            status: result.status === "completed" ? 200 : 502,
            headers: { "cache-control": "no-store" },
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : "daily change feed failed";
          console.error("[change-feed] run failed", error);
          return Response.json({ status: "failed", message }, { status: 500 });
        }
      },
    },
  },
});
