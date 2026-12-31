# User guide

These Markdown files are the practitioner guide on the Practice Manager documentation site. Change them by pull request.

## What belongs here

- Everyday features available to a **regular admin** of a practice.
- Installation, setup, configuration and superadmin tasks belong in the technical documentation elsewhere in `docs/`, not here.
- Check every step against the running product. Do not describe a control you have not seen.

## Add or edit a page

Each page is one `.md` file in this folder. The file name is its address: `quotes.md` is `/guide/quotes`. A new file appears in the menu without any code change.

Start the file with:

```yaml
---
title: Quotes
section: Patients
order: 350
summary: Prepare and check a priced proposal before delivery.
---
```

| Field | Use |
| --- | --- |
| `title` | Page heading and menu label. |
| `section` | Menu section. Sections are ordered by their first page. |
| `order` | Position in the menu. |
| `summary` | One sentence under the heading and on home page cards. |
| `replaces` | Old page names that should redirect here. |

`index.md` is the home page. Its `cards` list names the pages to feature.

## Writing

- Use plain Markdown, so the GitHub preview is close to the published page.
- Do not add a `#` heading; the site and `title` supply it. Start headings at `##`.
- Link to other pages by file name, for example `[Quotes](quotes.md)`.
- A journey guide follows one shape: when you would use it, numbered steps with screenshots, what to check before you finish, and what comes next.

## Screenshots

- **Only made-up data.** Never capture a real patient, contact, provider or practice. Take screenshots from a separate, empty database.
- Sign in as a regular admin, so superadmin menus do not appear.
- Save PNGs under `../images/guide/` and give every image alt text.

## Check your change

```bash
node --test apps/core/test/userGuideContent.test.js
```
