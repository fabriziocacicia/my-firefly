# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Firefly sync**: when you delete part of a merged voucher/card purchase in Firefly, the remaining splits count as separate purchases at their own prices.
- **Buoni Pasto**: use your most-used voucher account at checkout or simulate generic vouchers with a custom value and optional quantity.
- **Al Volo Price Check & Meal Voucher Calculator**: check product prices, unit rates, and deal scores instantly on Al Volo, and open the Buoni Pasto calculator sheet from the header to compute voucher and card remainders at checkout.

### Changed
- **Meal Vouchers**: cap meal-voucher usage at 8 vouchers per purchase across the Al Volo calculator, Receipt Workbench, and receipt APIs (account balances and recharges remain uncapped).

### Fixed
- **Price history**: verifying a receipt keeps its unit price stable, and correcting the weight recalculates the rate from the amount paid.
- **Receipts, catalog and voucher settings**: enter decimal values with a comma or a dot without losing digits on Italian iPhone keyboards.
- **Al Volo**: unit rates match the displayed purchase, and unavailable prices or balances can be retried without being mistaken for missing data.
- **Adaptive navigation**: receipt prices stay readable beside the sidebar, and the Altro menu keeps every destination within reach on short screens.
- **Dropdowns**: press Escape once to close the list and keep editing, then again to close the dialog.

### Removed
- **Legacy Standalone Write Flows**: removed manual **Log Price** from Catalog and the standalone **Buoni Pasto** Firefly splitter from Quick Workflows so recorded prices and meal-voucher splits flow through Receipt Workbench and Firefly Backlog (existing manual prices stay readable, and the read-only checkout calculator stays in Al Volo).

## [v0.5.0] - 2026-12-29

### Changed
- **Adaptive Navigation & Touch Ergonomics**: replaced the scrolling top navigation bar with a mobile bottom tab bar (plus an "Altro" sheet that auto-hides when typing), a narrow-desktop icon rail, a collapsible wide-desktop sidebar, and mobile numeric keypad hints that prevent input zoom.

## [v0.4.0] - 2026-12-29

### Added
- **iPhone Home Screen and Direct Links**: install the companion on your iPhone and return to your last sub-tab and filters when switching sections.
- **Session Expiry Notice**: sign in again without losing your receipt draft or attachment, and retry interrupted uploads without creating a second receipt.

### Changed
- **Music Orders**: opening the order form reuses recently loaded payment accounts to avoid an extra request.
- **Browser privacy**: balances, account lists and people now reload from the server instead of being saved in the browser's query cache.
- **Startup**: Al Volo and Receipt Workbench open faster by downloading other sections and the item editor only when needed.
- **Data refresh**: balances and meal vouchers update after receipt sync and Quick Workflows payments, and returning to the app refreshes outdated catalog and account data.

### Fixed
- **Dropdowns**: highlighted choices stay visible when navigating by keyboard, even inside a dialog.
- **Voucher splits**: if a selected payment account disappears, choose a replacement before submitting the split.
- **Firefly Version Badge**: the top navigation bar now shows the connected Firefly III version instead of "unknown".
- **Refund Reviews**: when the database is busy, saving a refund-review answer or deleting orphan prices now asks you to retry instead of failing with a server error.
- **Firefly Sync**: a sync that mirrored deleted receipts now reports success even when leftover attachment files cannot be cleaned up afterwards.
- **Shared Subscriptions Preview**: multi-transaction and warning previews expand their planned Firefly transactions on first render without a collapsed flash.
- **Receipt Workbench**: failed local draft autosaves now show an actionable warning with a retry option while keeping your edits in memory until a save succeeds.
- **Receipt Workbench**: editing, clearing, or submitting from an outdated browser tab now warns and pauses writes—even after an attachment-only replacement—until you confirm reloading the latest saved draft.
- **Asset Accounts**: unknown or malformed asset account types safely fall back to Standard instead of breaking account display.

## [v0.3.2] - 2026-12-20

### Fixed
- **Navigation & Footer Accessibility**: keyboard focus stays in view, screen readers can identify the active page and Firefly connection status on mobile, and footer and status text meet WCAG AA contrast.

## [v0.3.1] - 2026-12-18

### Changed
- **Dialogs**: `Tab` keeps focus inside the dialog, and dragging selected text outside no longer closes it.

## [v0.3.0] - 2026-12-17

### Added
- **Refund Account Suggestions**: Accounts & Chains now suggests likely stores for unassociated refund accounts using transaction evidence first and account names as a fallback; each suggestion still requires confirmation.
- **People Management & Multi-Currency Firefly Account Linking**: manage first-class `People` profiles in `Accounts & Chains → People` linked to Firefly III `Expense`, `IOU` (`Liability`), and `Margins` (`Revenue`) accounts across currencies (at most one linked account per type and currency, while keeping Firefly III as the single source of truth), discover and group unlinked accounts read-only via **Smart Suggest**, and attach or create a `Person` directly when classifying an expense account as `Person`.
- **Shared Subscriptions in Quick Workflows (Spotify & iCloud+)**: configure Spotify and iCloud+ family plans (up to 6 participants linked to `People` EUR `IOU` accounts) and log monthly payments with editable Italian billing months, live exact-cent splits with `-0.01 €` rounding selection, mixed Apple Credit + card transactions, duplicate detection, and `Person` deletion protection.

### Changed
- **Quick Workflows**: replaced the legacy **Family Subscription Replicator** widget with the configurable **Shared Subscriptions** section while keeping the **Buoni Pasto / Split Payment Wizard** intact.

## [v0.2.0] - 2026-12-13

### Added
- **Firefly III Deletion Mirroring**: receipts fully deleted in Firefly III are removed from the companion on the next sync, together with their prices and photos.
- **Leftover Price Review**: review and remove legacy prices no longer backed by a receipt line.
- **Partial Refunds**: when part of a linked Firefly III purchase is split off to the store's refund account, Receipt reviews asks which purchase was partly refunded and whether its price history keeps the checkout or the net price; you can also answer that a whole item was returned instead. After upgrading, existing partial refunds may appear there, and the purchases involved are left out of spending and prices until you answer.
- **Receipt-Line Partial Refunds**: Receipt reviews now lets you identify the partly refunded line by its ID, quantity and original total, then choose the checkout or net unit price shown before confirming. Confirmed refunds reduce spending without changing the saved receipt; later refunds account for earlier confirmations, and repeating a confirmation never deducts it twice.
- **Music Orders & Music Store Classification**: classify Beatport, Traxsource, Qobuz, and Bandcamp expense accounts as Music Stores (isolating them from the grocery Firefly Backlog), enter single- or multi-track purchases from the dedicated Music Orders page (with bulk receipt pre-fill from pasted email or .rtf/.txt/.eml files for Beatport and Traxsource), and recognize existing DJ/Track orders from Firefly III without modifying historical transactions.
- **Partial Unit Returns**: Receipt reviews shows how many units of a line were returned, with a single confirmation button and no price choice. Only the returned units are deducted from spending, at their receipt price; the kept units retain their original price.

### Changed
- **Receipt Reviews**: the Firefly Backlog's "Refund reviews" queue is renamed "Receipt reviews" and includes leftover prices.
- **Tag Analytics**: Total Spend now says it excludes receipt-wide discounts such as coupons, which explains why it can be higher than the amount paid in Firefly III.

### Fixed
- **Store Refund Accounts**: ignoring, restoring or unlinking a purchase that has just become a return is now refused, so removing the refund account later restores its product link, price and voucher merge.
- **Receipt Payments and Refunds**: saved receipt lines keep their original sold-by-weight or packaged mode, so later catalog changes no longer alter their Firefly payment splits or refund recognition. Existing lines inherit the current product mode when upgrading.

## [v0.1.0] - 2026-12-07

### Added
- **Receipt Workbench**: tabular and card-based receipt entry with real-time computed totals, basket discounts, image attachments, local draft autosave, and 1-click split pushing to Firefly III.
- **Accounts & Chains**: live Firefly III expense account lookup, multi-type business modeling with retail chain inheritance, dynamic sector categories, and meal voucher asset account management.
- **Canonical Catalog & Backlog Sync**: canonical product catalog, hierarchical Firefly III tags with automatic expansion, historical backlog reconciliation with async sync jobs, and normalized unit-price analytics.
- **Smart Workflows**: meal voucher / card remainder splitter and recurring family plan transaction generators.
- **Unified Versioning**: lockstep SemVer exposed in backend `/health` and OpenAPI metadata, frontend footer, and on-demand semantic releases.
