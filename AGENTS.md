# Project guidance

This file holds the rules for anyone working in this repository, human or agent. `CLAUDE.md` imports it.

Security stage: public

Security is rated high: Empire is the only web game with a server and online play, so it gets full security checks, server rules, and abuse limits.

Polish is also rated high: changes to logic come with tests, speed matters, and every pull request gets an independent review, including text-only edits.

## Working here

- The IHTFY web games manager oversees this game and sets its priorities. Raise anything that affects other games or the shared site there.
- The default branch is `master`. Pushing to it runs the checks and then deploys the live site, functions, and database rules, so work on a branch and merge only when its checks pass.
- This repository is public. Keep commits, pull requests, issues, and files free of secrets, personal details, private machine names, local file paths, and network addresses, and don't name the tools used to write a change.

## Spelling

Use American English spelling everywhere: UI text, comments, docs, string values, identifiers, file names, and the word list (`public/words.txt`). For example "color" not "colour", "center" not "centre", "gray" not "grey", "organize" not "organise", "favorite" not "favourite". Fix any British spelling you come across, but never change spelling that is part of an API, a file format, a quotation, or a name.

## Layout

For UI work, read [the responsive layout lessons](docs/responsive-layout.md) before changing screen structure or breakpoints. Preserve the established portrait phone layouts, keep screen and dialog borders inside the viewport, and keep essential actions visible without scrolling. Optimize phone landscape layouts around the main content, especially the game table.
