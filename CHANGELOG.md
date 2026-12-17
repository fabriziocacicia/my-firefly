# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [v0.3.0] - 2026-12-17

### Added
- **Refund Account Suggestions**: Accounts & Chains now suggests likely stores for unassociated refund accounts using transaction evidence first and account names as a fallback; each suggestion still requires confirmation.
- **People Management & Multi-Currency Firefly Account Linking**: manage first-class `People` profiles in `Accounts & Chains → People` linked to Firefly III `Expense`, `IOU` (`Liability`), and `Margins` (`Revenue`) accounts across currencies (at most one linked account per type and currency, while keeping Firefly III as the single source of truth), discover and group unlinked accounts read-only via **Smart Suggest**, and attach or create a `Person` directly when classifying an expense account as `Person`.
- **Shared Subscriptions in Quick Workflows (Spotify & iCloud+)**: configure Spotify and iCloud+ family plans directly from the UI (up to 6 total participants — you plus at most 5 shared co-subscribers — with monthly total, personal/member weights, personal expense account, optional Firefly Bill, optional Apple/digital credit asset account, separate personal/member categories and tags, and co-subscribers chosen from `People` with an active `EUR` `IOU` liability), auto-suggest and freely edit the Italian billing month and year (`same month` for Spotify, `+1 month` for iCloud+), preview exact integer-cent splits with one-click `-0.01 €` rounding relocation, split mixed Apple Credit + fallback card charges across 1–2 Firefly transactions (attaching the Bill to personal splits), detect possible duplicate Firefly transactions before posting, remember the last fallback card, apply temporary one-off monthly overrides without altering saved defaults, and prevent accidental deletion of a `Person` still referenced by a subscription.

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
