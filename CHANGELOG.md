# Changelog

## 1.7.0 (2027-01-01)

### Features

* enhance release workflow with macOS rebuild validation and sync PR automation b97557b

## 1.6.0 (2027-01-01)

### Features

* add create patient document shortcut and update dashboard card order 7c41b21
* add import/export shortcut to Tools card and update related tests 4729186
* add shortest unique prefix function for checksum handling and implement related tests 2a0e0a6
* add solo edition detection to AdminHeader and setup status API 55b540e
* add support for Desktop Solo edition and update related functionality b21f1d1
* enhance Tools card interaction and shortcut menu accessibility 06f8b67
* implement database migration functionality with UI support for superadmins 17f50d4
* implement one-shot create functionality for patient document types and update related components 8a95b7c
* implement relogin functionality for admin users 5e02709
* update Docs card to display patient documents shortcuts and improve layout 17c177c
* update versioning across manifests to 1.5.0 and add verification tests for package versions 9cdb5b1

## 1.5.0 (2026-12-30)

### Features

* add decorative elements to PatientModal for improved visual hierarchy 1f70a25
* add host route alias functionality for private domains 559de8d
* add NDIS agent card artwork and update related components for improved visibility 8602be3
* add new asset paths to .gitignore for allied health and funders resources a696567
* add new image assets for allied health and funders to enhance visual elements 9f14273
* add patient data import 3675111
* add preview deployment promotion script and related tests 5261abd
* add private overlay management API for superadmin controls e0d4472
* add support for Markdown file previews and enhance file type detection 60f31f0
* add walkthrough for creating patient records and uploading files a7f1724
* enhance agent card styles with default artwork and helper visibility 63f7d8c
* enhance form actions with patient linking functionality ef1ca2f
* enhance goal handling in clinical profile and intake goals extraction 8c1e349
* enhance migration history handling to update checksums on conflict 0177cd8
* enhance migration status handling and add app version tracking 88d886e
* enhance patient import functionality with new indexing and appointment restoration tests 44213d9
* enhance solo backup functionality with new authentication and federated auth documentation 6526241
* implement database migration worker and update related configurations 2bbc005
* implement PDF preview functionality and enhance file preview capabilities 2ea1151
* implement SHA-256 checksum tracking for migration history and remove app version tracking 2588c39
* implement solo automatic backup functionality with record modification tracking 360d11c
* implement version verification script and update related configurations 239346c
* remove inserted_at references from migration history and related tests 23bdef3
* simplify ToolsAdminPage by removing unused state and functions, and enhance card descriptions 1f8351d
* update migration history to include checksum handling and enhance related tests 2005dce
* update preview domain handling to support private hostnames and improve error handling 22c190f
* update source-browser documentation to include snapshot version and ZIP archive links 53b224a

### Bug Fixes

* explain missing release metrics credentials 8db9cfb
* preserve csv patient attachments ae7f058
* remove unnecessary useMemo dependency failing lint be44fb2
* replace useState with useCallback in admin dashboard 804db5f
* serve release metrics API from public core d5d41ec
* use Google JWT bearer grant type 12dab49

## 1.4.0 (2026-12-22)

### Features

* cap the email-derived prefix length in generated admin handles 2cf1e81
* implement desktop update functionality with auto-updater integration ed06666

### Bug Fixes

* package desktop releases on Windows 10896df

## 1.3.0 (2026-12-18)

### Features

* add feedback feature for admin and superadmin ca38ee4
* add patient recordings and chunk management for live transcription audio c1b319d
* add per-feature AI model and API key configuration 8a8a366
* add report feedback overlay and submission functionality 4c41039
* add setup and import/export utility cards to admin tools with corresponding icons and actions b47816a
* added /code source page deb0e78
* **admin-cards:** add Admin Card Sizes page with various card components and layout dc5c496
* **assessment:** add markdown normalization for assessment score sheets and corresponding tests 3d549df
* **assessment:** implement auto-linking of assessment sheets based on latest drafts 7c5e40a
* **auth:** enhance admin authentication flow with stable subject resolution and username fallback d4eef7e
* **auth:** implement password reset and change functionality for admin accounts 3daf944
* **deploy:** add one-shot worker compose stacks for dev and production 0755b96
* enhance admin login process with email identifier and rate limiting 0a56d5f
* enhance admin user management with self-update capabilities and database connection handling 366a96e
* enhance AI service integration with OpenRouter for web search and transcription 69758b2
* Enhance domain-specific AI provider configurations 0109aca
* enhance FCA report generation and template handling 22ac7ba
* enhance feedback management with superadmin controls 74038f4
* enhance first-run setup experience with architecture-specific tasks and improved release packaging 3f81824
* enhance guardrails to prevent attributing findings to clinical notes and records in FCA report generation 5e5e774
* enhance report details with additional fields and improve preview functionality 9db0dcc
* enhance report generation and estimation logic for FCA reports c1a5f85
* enhance standalone preparation by filtering out desktop release artifacts 00bd32a
* enhance superadmin identity creation and update emergency access documentation ce881a6
* **fca:** add assessment drafting and analyst run control f2e8d73
* **fca:** add updatable Word table of contents 587e40f
* **fca:** give each domain one editable voice prompt 38c9094
* **fca:** let each domain override the approved language stems 0d6bfdf
* **fca:** link assessment score sheets into the report 0c5427b
* **fca:** review and adjust the prompt from the builder 241e015
* **feedback:** add notes functionality to feedback submissions 168fdca
* **feedback:** let superadmins annotate feedback for the practice f2133bf
* Implement admin identity backfill process and enhance identity model with new columns a234bf0
* implement Australian date input component and enhance date formatting across the application 8a053d8
* implement email change flow for admin users 455c7e9
* implement legacy password hash loading and enhance rate limit table management 7028170
* implement ModalCloseButton component and replace existing close buttons across various modals 835de13
* implement superadmin account seeding and update related functionalities 1eb0ded
* **inbound-email:** enhance domain inference for inbound emails and add tests e4d1925
* **jobs:** enhance environment health tracking and worker reporting 4f27d7c
* **patients:** enhance assessment agent handling and job status updates ed53727
* **patients:** implement temporary agent card placement override and related sorting logic e158e24
* **patients:** simplify FCA summary label and adjust summary style order logic d0f18b4
* remove AGPL-3.0 source link and related text from footer 54e151f
* reposition ModalCloseButton for improved accessibility and layout d483669
* require participant pronouns for FCA report queuing and enhance handling in builder 6a7ef74
* sanitize release notes by stripping GitHub issue and commit references 2fd4c4a
* **scribe:** prevent action items for assessment drafts and update related logic 05087af
* **suggestions:** add stable comparison keys for concern and intervention suggestions 90340e4
* **suggestions:** implement pending suggestions logic for concerns and interventions to avoid duplicates 0371c84
* **tables:** implement formal report and draft table management with schema handling f249f68
* update admin authentication flow and add self-service auth routes a639015
* Update AI service provider order and enhance validation tests for advanced setup f993a84
* update callout variant handling and tests for recommendation and funding request 3c63b98
* update NDIS FCA report builder and queue summary to enhance clarity and remove unnecessary fields bce7a39
* update participant source step for booking contact in FCA report builder 15807d1
* update report details to retain unfilled fields as "Not provided" and adjust occupational therapist display 7c640dc
* update status badge styling for feedback entries a2e40cd
* update superadmin seeding process and enhance related documentation 547a65b

### Bug Fixes

* **db:** add the content_relationships keys only where content.id is unique c2f871f
* **db:** let a branch's owner login assume the runtime role 4aeb4f5
* **deploy:** keep the one-shot stack's environment in deploy/docker/env f9249cb
* **deploy:** update database URL handling for one-shot stacks to prevent misconfiguration 1d2dc29
* **docs:** add notes on CRLF issues for POSIX shell scripts and enforce LF line endings af3a326
* **fca:** keep every reviewed support in the report 1f8e713
* **patients:** keep agent card controls inside the artwork frame 3d891cc
* **transcript:** adjust styling for TranscriptRowsDisplay component 2e540ee
* update last updated date in product commitments and licensing decisions 04a17a7

## 1.2.0 (2026-11-25)

### Features

* **identity:** add the identity model for users, emails, credentials and tokens (0c00be5)

### Bug Fixes

* **identity:** enable RLS on the identity tables in both install paths (1beeb94)

## 1.1.0 (2026-11-24)

### Features

* **homepage:** allow a code-supplied hero portrait (939edb9)

## 1.0.0 (2026-11-20)

### Features

* initial release of practice-manager monorepo (f52218e)
