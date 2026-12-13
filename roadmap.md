# Roadmap

- [x] Protect HE441203's locality-only public address across registry imports; verify database writes, rendered profile, SSR payload and structured data

- [x] Connect Google Analytics and track all BusinessHub outbound links
- [x] Track confirmed live purchases; verify all click placements and controlled purchase/deduplication checks

- [x] Weekly AI Gateway guide generation from registry statistics and formation packages
- [x] Admin draft review, editing and explicit publishing; public guides and sitemap integration
- [x] Verify generation, permissions and review flow; configure weekly schedule

- [x] Profile remaining slow backend queries; add targeted indexes / rewrites to keep CPU low
- [x] Mobile optimisation for /directory and /companies/a-z listings (narrower layout, faster scroll, instant-load caching like district pages)

- [x] Fix stalled OFAC SDN import (background worker + heartbeat + DB watchdog, 2026-09-01)
- [x] Replace request-bound OFAC import with bounded, database-checkpointed slices
- [x] Apostille follow-up billing: add-on product, admin "Bill apostille" action, payment-request email
- [x] Company Monitoring (5 companies, €99/yr) + Complete Certificate Pack (€260) + public add-on services (apostille €100, translation €90; courier = note only, price depends on region/weight)

- [x] Branded sign-up/auth emails from notify.companieshousecyprus.com (delivery visible in logs)
