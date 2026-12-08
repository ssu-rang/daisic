# Daisic music knowledge

Guides the agent reads while composing. Each file is one topic with front matter:

```
---
id: genre/uk-garage          # unique id, used by the consult tool
title: UK garage and 2-step
summary: one line shown in the catalog sent with every request
keywords: comma separated words in any language that suggest this guide
related: ids of guides that usually help together
applies: new | edit | any    # optional; new = composing from scratch, edit = revisions
---
Practical guidance written against Daisic's real tools and instruments.
```

`web/knowledge.ts` preloads the best matching guides (request words, recent requests, project instruments, task type and related guides) within a token budget, and lists the rest as a catalog the model can load with `consult`. The keywords only speed up the common case; any language works through the catalog.

All guides and their examples were written for Daisic and are covered by the project license. They contain no transcriptions of existing songs. Only mention instruments and settings that `web/instruments.ts` and `web/tools.ts` implement.
